import { describe, expect, it } from 'vitest'
import en from '@/locales/en'
import fr from '@/locales/fr'
import { connectionErrorCodes } from '@/lib/connection-errors'
import { connectionCsvFallbacks } from './connection-csv-fallback'
import { asFileImportPlatform } from './file-import-events'

function readCopy(locale: unknown, key: string): unknown {
  if (typeof locale !== 'object' || locale === null) return undefined
  const entries = locale as Record<string, unknown>
  if (Object.hasOwn(entries, key)) return entries[key]
  const dot = key.indexOf('.')
  return dot >= 0 ? readCopy(entries[key.slice(0, dot)], key.slice(dot + 1)) : undefined
}

describe('connection CSV fallback', () => {
  it('selects the existing broker importer or the generic CSV importer', () => {
    expect(Object.fromEntries(Object.entries(connectionCsvFallbacks)
      .map(([platform, fallback]) => [platform, asFileImportPlatform(fallback.importer)]))).toEqual({
      'rithmic-protocol': 'rithmic-orders',
      rithmic: 'rithmic-orders',
      tradovate: 'tradovate',
      ibkr: 'ibkr-pdf-import',
      dxfeed: 'csv-ai',
      thor: 'csv-ai',
      ig: 'ig',
      etp: 'csv-ai',
    })
  })

  it.each([en, fr])('has instructions, button labels and error copy in each locale', (locale) => {
    for (const { instructions } of Object.values(connectionCsvFallbacks)) {
      expect(instructions.length).toBeGreaterThanOrEqual(2)
      for (const key of instructions) expect(readCopy(locale, key), key).toEqual(expect.any(String))
    }
    for (const code of connectionErrorCodes) {
      expect(readCopy(locale, `connectionFallback.errors.${code}`), code).toEqual(expect.any(String))
    }
    for (const key of ['importCsv', 'importStatement', 'rithmicCredentials']) {
      expect(readCopy(locale, `connectionFallback.${key}`), key).toEqual(expect.any(String))
    }
    const rithmicHeaders = readCopy(locale, 'import.type.rithmicOrders.details')
    for (const header of ['Qty Filled', 'Avg Fill Price', 'Commission Fill Rate', 'Order Number']) {
      expect(rithmicHeaders).toContain(header)
    }
    for (const key of ['ibkrUnsupported', 'ibkrReadFailed', 'ibkrExtracting', 'ibkrRemoveFile', 'ibkrProcessingSummary', 'ibkrNoClosedTrades']) {
      expect(readCopy(locale, `connectionFallback.${key}`), key).toEqual(expect.any(String))
    }
    expect(readCopy(locale, 'connectionFallback.ibkrExport')).toMatch(/English|anglais/)
  })
})
