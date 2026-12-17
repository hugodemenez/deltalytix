import { asConnectionErrorCode, type ConnectionErrorCode, type ConnectionStep } from './connection-errors'
import { getFallbackSystems, RITHMIC_PROTOCOL_CORE_GATEWAY_ID, RITHMIC_PROTOCOL_GATEWAYS } from './rithmic-protocol/systems'

export type ConnectionPlatform = 'rithmic-protocol' | 'rithmic' | 'tradovate' | 'ibkr' | 'dxfeed' | 'thor' | 'ig' | 'etp'

type ConnectionContext = {
  system_name?: string
  gateway_id?: string
  gateway_label?: string
  environment?: string
  source_ui?: string
  legacy_oauth_bridge?: boolean
}

export function connectionEventProperties(
  platform: ConnectionPlatform,
  step: ConnectionStep,
  context: ConnectionContext = {},
  errorCode?: ConnectionErrorCode,
) {
  const gateway = RITHMIC_PROTOCOL_GATEWAYS.find(({ id }) => id === context.gateway_id)
  const environment = context.environment
  const sourceUi = context.source_ui
  return {
    service: platform,
    platform,
    source: 'connections_page',
    step,
    error_code: asConnectionErrorCode(errorCode),
    system_name: getFallbackSystems(gateway?.id ?? RITHMIC_PROTOCOL_CORE_GATEWAY_ID)
      .find((name) => name === context.system_name),
    gateway_id: gateway?.id ?? (context.gateway_id === 'custom' ? 'custom' : undefined),
    gateway_label: gateway?.label === context.gateway_label ? gateway?.label : undefined,
    environment: environment === 'demo' || environment === 'live' || environment === 'production' || environment === 'test'
      ? environment : undefined,
    source_ui: sourceUi === 'connect_view' || sourceUi === 'credentials_manager' ? sourceUi : undefined,
    legacy_oauth_bridge: typeof context.legacy_oauth_bridge === 'boolean' ? context.legacy_oauth_bridge : undefined,
  }
}
