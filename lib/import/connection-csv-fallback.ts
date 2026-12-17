import type { ConnectionPlatform } from '@/lib/connection-event-properties'
import type { FileImportPlatform } from './file-import-events'

const generic = {
  importer: 'csv-ai',
  instructions: ['connectionFallback.genericExport', 'connectionFallback.genericColumns'],
} as const

const rithmic = {
  importer: 'rithmic-orders',
  instructions: ['connectionFallback.rithmicExport', 'import.type.rithmicOrders.details'],
} as const

export const connectionCsvFallbacks = {
  'rithmic-protocol': rithmic,
  rithmic,
  tradovate: {
    importer: 'tradovate',
    instructions: ['connectionFallback.tradovateReport', 'connectionFallback.tradovateExport'],
  },
  ibkr: {
    importer: 'ibkr-pdf-import',
    instructions: ['connectionFallback.ibkrStatement', 'connectionFallback.ibkrExport'],
  },
  dxfeed: generic,
  thor: generic,
  ig: {
    importer: 'ig',
    instructions: ['connectionFallback.igExport', 'import.type.ig.details'],
  },
  etp: generic,
} as const satisfies Record<ConnectionPlatform, { importer: FileImportPlatform; instructions: readonly string[] }>
