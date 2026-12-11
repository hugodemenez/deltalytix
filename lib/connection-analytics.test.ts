import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  captureConnectionCreated,
  captureConnectionCsvFallbackClicked,
  captureConnectionFailed,
  captureImportCompleted,
  captureImportFailed,
  captureImportStarted,
} from './connection-analytics'
import { captureServerConnection } from './connection-analytics-server'

const { browserCapture, serverCapture } = vi.hoisted(() => ({
  browserCapture: vi.fn(),
  serverCapture: vi.fn(),
}))
vi.mock('posthog-js', () => ({ default: { capture: browserCapture, is_capturing: () => true } }))
vi.mock('./posthog-server', () => ({ capturePostHogEvent: serverCapture }))

const details = {
  system_name: 'Rithmic 01',
  gateway_id: 'core',
  environment: 'production',
  username: 'secret user',
  password: 'secret password',
  apiKey: 'secret key',
  token: 'secret token',
  accountNumber: 'private account',
  fileName: 'private.csv',
  message: 'private broker text',
}

describe('connection and file-import telemetry', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN', 'test')
    vi.stubGlobal('window', {})
    return () => {
      vi.unstubAllEnvs()
      vi.unstubAllGlobals()
    }
  })

  it('uses the same allowlisted properties for browser and server connection events', async () => {
    captureConnectionCreated('rithmic-protocol', 'storage', details)
    captureConnectionFailed('rithmic-protocol', 'credentials_submit', 'BROKER_PERMISSION_DENIED', details)
    await captureServerConnection('synthetic-user', 'rithmic-protocol', 'credentials_submit', details, 'BROKER_PERMISSION_DENIED')

    const baseline = {
      platform: 'rithmic-protocol',
      service: 'rithmic-protocol',
      source: 'connections_page',
      system_name: 'Rithmic 01',
      gateway_id: 'core',
      environment: 'production',
    }
    expect(browserCapture.mock.calls).toEqual([
      ['connection_created', { ...baseline, step: 'storage' }],
      ['connection_failed', { ...baseline, step: 'credentials_submit', error_code: 'BROKER_PERMISSION_DENIED' }],
    ])
    expect(serverCapture).toHaveBeenCalledWith({
      distinctId: 'synthetic-user',
      event: 'connection_failed',
      properties: { ...baseline, step: 'credentials_submit', error_code: 'BROKER_PERMISSION_DENIED' },
    })
  })

  it('drops free-form broker values even under recognized telemetry fields', async () => {
    const unsafe = {
      system_name: 'private broker system',
      gateway_id: 'custom',
      gateway_label: 'private.gateway.example',
      environment: 'private environment',
      source_ui: 'private URL',
      prop_firm_id: 'private broker record',
    }
    captureConnectionFailed('rithmic-protocol', 'credentials_submit', 'BROKER_REJECTED', unsafe)
    await captureServerConnection('synthetic-user', 'rithmic-protocol', 'credentials_submit', unsafe, 'BROKER_REJECTED')
    for (const properties of [browserCapture.mock.calls[0][1], serverCapture.mock.calls[0][0].properties]) {
      expect(properties.gateway_id).toBe('custom')
      expect(JSON.stringify(properties)).not.toContain('private')
    }
  })

  it('reports the importer, outcome and count using only controlled values', () => {
    captureConnectionCsvFallbackClicked('tradovate', 'TOKEN_EXCHANGE_FAILED')
    captureImportStarted('tradovate')
    captureImportFailed('tradovate', 'parse', 'PARSE_FAILED')
    captureImportCompleted('tradovate', 4)
    expect(browserCapture.mock.calls).toEqual([
      ['connection_csv_fallback_clicked', { platform: 'tradovate', error_code: 'TOKEN_EXCHANGE_FAILED' }],
      ['import_started', { platform: 'tradovate' }],
      ['import_failed', { platform: 'tradovate', error_code: 'PARSE_FAILED', step: 'parse' }],
      ['import_completed', { platform: 'tradovate', trade_count: 4 }],
    ])
  })
})
