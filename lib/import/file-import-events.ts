export const fileImportPlatforms = [
  'csv-ai', 'tradezella', 'tradovate', 'quantower', 'topstep', 'ninjatrader-performance',
  'rithmic-performance', 'rithmic-orders', 'ibkr-pdf-import', 'atas', 'ig', 'ftmo', 'deepcharts',
] as const

export type FileImportPlatform = (typeof fileImportPlatforms)[number]
export type FileImportStep = 'parse' | 'mapping' | 'save'
export type FileImportError =
  | 'PARSE_FAILED' | 'MAPPING_FAILED' | 'NO_TRADES' | 'DUPLICATE_TRADES'
  | 'NO_TRADES_ADDED' | 'STORAGE_FAILED' | 'USER_NOT_AUTHENTICATED'

const platformIds = new Set<string>(fileImportPlatforms)

export function asFileImportPlatform(value: unknown): FileImportPlatform | undefined {
  return typeof value === 'string' && platformIds.has(value) ? value as FileImportPlatform : undefined
}

export function fileImportEventProperties(
  platform: FileImportPlatform,
  details: { step?: FileImportStep; code?: FileImportError; tradeCount?: number } = {},
) {
  return { platform, step: details.step, error_code: details.code, trade_count: details.tradeCount }
}
