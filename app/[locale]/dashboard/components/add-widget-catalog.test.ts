import { describe, expect, it } from 'vitest'
import type { Layouts, Widget, WidgetType } from '../types/dashboard'
import {
  omitPlacedWidgets,
  placedTypesForViewport,
  placedWidgetTypes,
} from './add-widget-catalog'

function widget(type: WidgetType, i: string = type): Widget {
  return { i, type, size: 'tiny', x: 0, y: 0, w: 3, h: 1 }
}

const catalog: { type: WidgetType }[] = [
  { type: 'calendarWidget' },
  { type: 'equityChart' },
  { type: 'tradeTableReview' },
  { type: 'tagResultsTable' },
  { type: 'cumulativePnl' },
]

describe('placedWidgetTypes', () => {
  it('collects unique types from the current layout', () => {
    expect(
      placedWidgetTypes([
        widget('calendarWidget'),
        widget('equityChart'),
        widget('calendarWidget', 'dup'),
      ])
    ).toEqual(new Set<WidgetType>(['calendarWidget', 'equityChart']))
  })

  it('is empty when the layout is missing', () => {
    expect(placedWidgetTypes(undefined).size).toBe(0)
  })
})

describe('placedTypesForViewport', () => {
  const layouts: Layouts = {
    desktop: [widget('calendarWidget'), widget('equityChart')],
    mobile: [widget('cumulativePnl')],
  }

  it('reads desktop types off the mobile breakpoint', () => {
    expect(placedTypesForViewport(layouts, false)).toEqual(
      new Set<WidgetType>(['calendarWidget', 'equityChart'])
    )
  })

  it('reads mobile types on the mobile breakpoint', () => {
    expect(placedTypesForViewport(layouts, true)).toEqual(
      new Set<WidgetType>(['cumulativePnl'])
    )
  })
})

describe('Other catalog widgets', () => {
  it('offers Screenshots, Chat and Mindset until each is placed', () => {
    const otherCatalog: { type: WidgetType }[] = [
      { type: 'chatWidget' },
      { type: 'mindsetWidget' },
      { type: 'screenshotsGallery' },
      { type: 'calendarWidget' },
    ]

    expect(
      omitPlacedWidgets(otherCatalog, []).map((item) => item.type)
    ).toEqual(['chatWidget', 'mindsetWidget', 'screenshotsGallery', 'calendarWidget'])

    expect(
      omitPlacedWidgets(otherCatalog, ['calendarWidget', 'screenshotsGallery']).map((item) => item.type)
    ).toEqual(['chatWidget', 'mindsetWidget'])
  })
})

describe('omitPlacedWidgets', () => {
  it('still offers tag results when the trade review table is already placed', () => {
    const available = omitPlacedWidgets(catalog, ['tradeTableReview'])
    expect(available).toContainEqual({ type: 'tagResultsTable' })
  })

  it('drops types already on the board and keeps the rest', () => {
    expect(
      omitPlacedWidgets(catalog, ['calendarWidget', 'equityChart']).map(
        (item) => item.type
      )
    ).toEqual(['tradeTableReview', 'tagResultsTable', 'cumulativePnl'])
  })

  it('returns the full catalog when nothing is placed', () => {
    expect(omitPlacedWidgets(catalog, []).map((item) => item.type)).toEqual(
      catalog.map((item) => item.type)
    )
  })

  it('returns an empty list when every type is already placed', () => {
    expect(
      omitPlacedWidgets(catalog, catalog.map((item) => item.type))
    ).toEqual([])
  })
})
