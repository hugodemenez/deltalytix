import { describe, expect, it } from "vitest"
import {
  buildScreenshotEntries,
  buildScreenshotTiles,
  countScreenshotsByOutcome,
  findScreenshotTileIndex,
  freePlanEntryDateCutoff,
  getScreenshotThumbnail,
  inlineScreenshotPath,
  isOptimizableScreenshotSource,
  isRenderableScreenshotSource,
  parseInlineScreenshotSlot,
  parseInlineImage,
  parseScreenshotThumbnailWidth,
  resolveTradeScreenshotSources,
  toTradeScreenshotTrade,
  tradeNetPnl,
  type TradeScreenshotSourceRow,
  type TradeScreenshotTrade,
} from "./trade-screenshots"

const sourceRow = (
  overrides: Partial<TradeScreenshotSourceRow> = {}
): TradeScreenshotSourceRow => ({
  id: "t1",
  groupId: null,
  instrument: "MNQ",
  entryDate: "2026-12-01T14:30:00.000Z",
  timeInPosition: 0,
  pnl: 100,
  commission: 4,
  quantity: 1,
  side: "long",
  accountNumber: "ACC-1",
  accountId: "acc-1",
  images: [],
  imageBase64: null,
  imageBase64Second: null,
  ...overrides,
})

const trade = (
  overrides: Partial<TradeScreenshotTrade> = {}
): TradeScreenshotTrade => {
  const images = overrides.images ?? ["https://cdn.test/a.png"]
  return {
    id: "t1",
    groupId: null,
    instrument: "MNQ",
    entryDate: "2026-12-01T14:30:00.000Z",
    timeInPosition: 0,
    pnl: 100,
    commission: 4,
    quantity: 1,
    side: "long",
    accountNumber: "ACC-1",
    accountId: "acc-1",
    ...overrides,
    images,
    imageKeys: overrides.imageKeys ?? images,
  }
}

describe("resolveTradeScreenshotSources", () => {
  it("prefers the images array over legacy fields", () => {
    expect(
      resolveTradeScreenshotSources(
        sourceRow({
          images: ["https://cdn.test/a.png", "https://cdn.test/b.png"],
          imageBase64: "https://cdn.test/legacy.png",
        })
      )
    ).toEqual(["https://cdn.test/a.png", "https://cdn.test/b.png"])
  })

  it("falls back to legacy URLs and never ships inline base64", () => {
    const sources = resolveTradeScreenshotSources(
      sourceRow({
        id: "abc",
        imageBase64: "https://cdn.test/legacy.png",
        imageBase64Second: "data:image/png;base64,AAAA",
      })
    )
    expect(sources[0]).toBe("https://cdn.test/legacy.png")
    expect(sources[1]).toMatch(/^\/api\/trade-screenshots\/abc\/l2\?v=[a-z0-9]+$/)
    expect(sources.join("")).not.toContain("base64")
  })

  it("keeps the legacy slot number when only the second field is set", () => {
    expect(
      resolveTradeScreenshotSources(
        sourceRow({ id: "x", imageBase64Second: "data:image/jpeg;base64,AAAA" })
      )
    ).toEqual([expect.stringMatching(/^\/api\/trade-screenshots\/x\/l2\?v=/)])
  })

  it("ignores empty values", () => {
    expect(
      resolveTradeScreenshotSources(sourceRow({ images: [""], imageBase64: " " }))
    ).toEqual([])
  })
})

describe("toTradeScreenshotTrade", () => {
  it("returns null when a trade has no usable screenshot", () => {
    expect(toTradeScreenshotTrade(sourceRow())).toBeNull()
  })

  it("keeps only the light fields", () => {
    const result = toTradeScreenshotTrade(
      sourceRow({ images: ["https://cdn.test/a.png"], imageBase64: "data:...", timeInPosition: 65 })
    )
    expect(result).not.toBeNull()
    expect(result).not.toHaveProperty("imageBase64")
    expect(result?.images).toEqual(["https://cdn.test/a.png"])
    expect(result?.timeInPosition).toBe(65)
  })
})

describe("buildScreenshotEntries", () => {
  it("classifies from net P&L (pnl minus commission)", () => {
    expect(tradeNetPnl({ pnl: 100, commission: 4 })).toBe(96)
    const entries = buildScreenshotEntries([
      trade({ id: "w", pnl: 100, commission: 4, images: ["w.png"] }),
      trade({ id: "l", pnl: -10, commission: 1, images: ["l.png"] }),
      // Gross win turned into a net loss by commission.
      trade({ id: "fee", pnl: 3, commission: 5, images: ["fee.png"] }),
      trade({ id: "be", pnl: 5, commission: 5, images: ["be.png"] }),
    ])
    const outcomes = Object.fromEntries(
      entries.map((entry) => [entry.tradeIds[0], entry.outcome])
    )
    expect(outcomes).toEqual({
      w: "win",
      l: "loss",
      fee: "loss",
      be: "breakeven",
    })
  })

  it("honours the configured breakeven range", () => {
    const [entry] = buildScreenshotEntries(
      [trade({ pnl: 12, commission: 2, images: ["x.png"] })],
      { min: -15, max: 15 }
    )
    expect(entry.outcome).toBe("breakeven")
  })

  it("merges trades of one explicit group that share the same screenshots", () => {
    const entries = buildScreenshotEntries([
      trade({ id: "a", groupId: "g", pnl: 50, commission: 1, images: ["s.png"], timeInPosition: 30 }),
      trade({ id: "b", groupId: "g", pnl: -20, commission: 1, images: ["s.png"], timeInPosition: 90 }),
    ])
    expect(entries).toHaveLength(1)
    expect(entries[0].tradeIds).toEqual(["a", "b"])
    expect(entries[0].netPnl).toBe(28)
    expect(entries[0].timeInPosition).toBe(90)
    expect(entries[0].outcome).toBe("win")
  })

  it("never merges ungrouped trades, even with identical time and image", () => {
    const entries = buildScreenshotEntries([
      trade({ id: "win", pnl: 100, commission: 0, images: ["s.png"] }),
      trade({ id: "loss", pnl: -300, commission: 0, images: ["s.png"] }),
    ])
    expect(entries).toHaveLength(2)
    expect(entries.map((entry) => entry.outcome).sort()).toEqual(["loss", "win"])
  })

  it("sorts newest first", () => {
    const entries = buildScreenshotEntries([
      trade({ id: "old", entryDate: "2026-11-01T10:00:00.000Z", images: ["o.png"] }),
      trade({ id: "new", entryDate: "2026-12-01T10:00:00.000Z", images: ["n.png"] }),
    ])
    expect(entries.map((entry) => entry.tradeIds[0])).toEqual(["new", "old"])
  })
})

describe("tiles and counts", () => {
  const entries = buildScreenshotEntries([
    trade({ id: "w", pnl: 100, images: ["w1.png", "w2.png"] }),
    trade({
      id: "l",
      pnl: -50,
      entryDate: "2026-11-30T10:00:00.000Z",
      images: ["l1.png"],
    }),
  ])

  it("creates one tile per image and filters by outcome", () => {
    expect(buildScreenshotTiles(entries, "all")).toHaveLength(3)
    expect(buildScreenshotTiles(entries, "win").map((tile) => tile.src)).toEqual([
      "w1.png",
      "w2.png",
    ])
    expect(buildScreenshotTiles(entries, "loss").map((tile) => tile.src)).toEqual([
      "l1.png",
    ])
  })

  it("counts screenshots, not trades", () => {
    expect(countScreenshotsByOutcome(entries)).toEqual({
      all: 3,
      win: 2,
      loss: 1,
      breakeven: 0,
    })
  })
})

describe("lightbox selection", () => {
  it("finds the same occurrence when grouped images are added, removed or reordered", () => {
    const before = buildScreenshotTiles(buildScreenshotEntries([
      trade({ groupId: "g", images: ["a.png", "b.png", "b.png", "c.png"] }),
    ]))
    const after = buildScreenshotTiles(buildScreenshotEntries([
      trade({ groupId: "g", images: ["b.png", "c.png", "b.png", "d.png"] }),
    ]))

    expect(findScreenshotTileIndex(after, before[2])).toBe(2)
    expect(findScreenshotTileIndex(after, before[3])).toBe(1)
    expect(findScreenshotTileIndex(after, before[0])).toBe(-1)
    expect(findScreenshotTileIndex([], before[2])).toBe(-1)
  })

  it("prefers the surviving trades when a group has different image lists", () => {
    const [selected] = buildScreenshotTiles(buildScreenshotEntries([
      trade({ id: "original", groupId: "g", images: ["a.png", "b.png"] }),
    ]))
    const tiles = buildScreenshotTiles(buildScreenshotEntries([
      trade({ id: "other", groupId: "g", images: ["a.png", "c.png"] }),
      trade({ id: "original", groupId: "g", images: ["a.png", "d.png"] }),
    ]))

    expect(tiles[findScreenshotTileIndex(tiles, selected)].entry.tradeIds).toEqual(["original"])
  })
})

describe("screenshot thumbnails", () => {
  it("allows exactly the supported widths", () => {
    expect(parseScreenshotThumbnailWidth("320")).toBe(320)
    expect(parseScreenshotThumbnailWidth("640")).toBe(640)
    for (const width of [null, "", "0", "319", "1280", "0320", "320.0", "320px"]) {
      expect(parseScreenshotThumbnailWidth(width)).toBeNull()
    }
  })

  it("builds inline variants with the original content revision and encoded trade ID", () => {
    const src = inlineScreenshotPath("trade/1", "a0", "abc")
    const path = "/api/trade-screenshots/trade%2F1/a0"
    expect(src).toBe(`${path}?v=abc`)
    expect(getScreenshotThumbnail(`${src}&w=other`)).toEqual({
      kind: "inline",
      src: `${path}?v=abc&w=320`,
      srcSet: `${path}?v=abc&w=320 320w, ${path}?v=abc&w=640 640w`,
    })
  })

  it("optimizes allowed stored sources and leaves other hosts untouched", () => {
    for (const src of ["/shot.png", "https://fhvmtnvjiotzztimdxbi.supabase.co/storage/v1/object/public/trades/a.png"]) {
      expect(getScreenshotThumbnail(src)).toEqual({ kind: "optimized", src })
    }
    for (const src of ["https://other.test/shot.png", "/shot.png?v=2", "/api/another-image"]) {
      expect(getScreenshotThumbnail(src)).toEqual({ kind: "original", src })
    }
  })
})

describe("parseInlineImage", () => {
  it("decodes raster data URLs", () => {
    const parsed = parseInlineImage("data:image/png;base64,iVBORw0KGgo=")
    expect(parsed?.contentType).toBe("image/png")
    expect(parsed?.bytes.length).toBeGreaterThan(0)
  })

  it("rejects SVG and non-image payloads", () => {
    expect(parseInlineImage("data:image/svg+xml;base64,PHN2Zz4=")).toBeNull()
    expect(parseInlineImage("data:text/html;base64,PGgxPg==")).toBeNull()
    expect(parseInlineImage("https://cdn.test/a.png")).toBeNull()
  })
})

describe("inline images inside the images array", () => {
  it("keeps them, in order, as authenticated slot URLs", () => {
    expect(
      resolveTradeScreenshotSources(
        sourceRow({
          id: "z",
          images: ["data:image/png;base64,AAAA", "https://cdn.test/b.png"],
        })
      )
    ).toEqual([
      expect.stringMatching(/^\/api\/trade-screenshots\/z\/a0\?v=/),
      "https://cdn.test/b.png",
    ])
  })
})

describe("inline image identity", () => {
  it("versions the URL by content and groups identical inline images", () => {
    const inline = "data:image/png;base64,AAAA"
    const a = toTradeScreenshotTrade(
      sourceRow({ id: "a", groupId: "g", images: [inline] })
    )
    const b = toTradeScreenshotTrade(
      sourceRow({ id: "b", groupId: "g", images: [inline], pnl: -10 })
    )
    expect(a?.images[0]).not.toBe(b?.images[0])
    expect(a?.imageKeys).toEqual(b?.imageKeys)
    const entries = buildScreenshotEntries([a!, b!])
    expect(entries).toHaveLength(1)
    expect(entries[0].tradeIds).toEqual(["a", "b"])

    const replaced = toTradeScreenshotTrade(
      sourceRow({ id: "a", images: ["data:image/png;base64,BBBB"] })
    )
    expect(replaced?.images[0]).not.toBe(a?.images[0])
  })
})

describe("source safety", () => {
  it("only renders same-origin paths and http(s) URLs", () => {
    expect(isRenderableScreenshotSource("/qa/a.png")).toBe(true)
    expect(isRenderableScreenshotSource("https://cdn.test/a.png")).toBe(true)
    expect(isRenderableScreenshotSource("//evil.test/a.png")).toBe(false)
    expect(isRenderableScreenshotSource("//same-origin.invalid/a.png")).toBe(false)
    expect(isRenderableScreenshotSource("/a\u0000.png")).toBe(false)
    expect(isRenderableScreenshotSource("/\\evil.test/a.png")).toBe(false)
    expect(isRenderableScreenshotSource("javascript:alert(1)")).toBe(false)
    expect(isRenderableScreenshotSource("not a url")).toBe(false)
  })

  it("drops unsafe stored values", () => {
    expect(
      resolveTradeScreenshotSources(
        sourceRow({ images: ["javascript:alert(1)", "https://cdn.test/ok.png"] })
      )
    ).toEqual(["https://cdn.test/ok.png"])
  })

  it("optimizes only same-origin and the storage host", () => {
    expect(isOptimizableScreenshotSource("/a.png")).toBe(true)
    expect(isOptimizableScreenshotSource("/api/trade-screenshots/x/l1")).toBe(false)
    expect(isOptimizableScreenshotSource("/qa/../api/trade-screenshots/x/l1")).toBe(false)
    expect(
      isOptimizableScreenshotSource("https://fhvmtnvjiotzztimdxbi.supabase.co/x.png")
    ).toBe(true)
    expect(isOptimizableScreenshotSource("https://other.test/x.png")).toBe(false)
  })
})

describe("slots and free plan window", () => {
  it("parses only known slots", () => {
    expect(parseInlineScreenshotSlot("l1")).toBe("l1")
    expect(parseInlineScreenshotSlot("a3")).toBe("a3")
    expect(parseInlineScreenshotSlot("l3")).toBeNull()
    expect(parseInlineScreenshotSlot("a")).toBeNull()
    expect(parseInlineScreenshotSlot("../x")).toBeNull()
  })

  it("starts the free window 14 days back at midnight", () => {
    const cutoff = new Date(freePlanEntryDateCutoff(new Date(2026, 11, 8, 15, 0)))
    expect(cutoff.getTime()).toBe(new Date(2026, 10, 24, 0, 0, 0, 0).getTime())
  })
})

describe("tile keys and local URLs with a query", () => {
  it("keeps a surviving image's key stable when a sibling is removed", () => {
    const before = buildScreenshotTiles(
      buildScreenshotEntries([trade({ id: "a", images: ["1.png", "2.png"] })])
    )
    const after = buildScreenshotTiles(
      buildScreenshotEntries([trade({ id: "a", images: ["2.png"] })])
    )
    expect(after[0].key).toBe(before[1].key)
  })

  it("distinguishes repeated identical images", () => {
    const tiles = buildScreenshotTiles(
      buildScreenshotEntries([trade({ images: ["s.png", "s.png"] })])
    )
    expect(new Set(tiles.map((tile) => tile.key)).size).toBe(2)
  })

  it("never optimizes a local URL that carries a query string", () => {
    expect(isOptimizableScreenshotSource("/shots/a.png?v=2")).toBe(false)
  })
})

it("skips inline images the route cannot serve", () => {
  expect(
    resolveTradeScreenshotSources(
      sourceRow({ images: ["data:image/svg+xml;base64,AAAA", "data:text/plain,hi"] })
    )
  ).toEqual([])
})
