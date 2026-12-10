import { asConnectionErrorCode, type ConnectionErrorCode, type ConnectionStep } from './connection-errors'

export type ConnectionPlatform = 'rithmic-protocol' | 'rithmic' | 'tradovate' | 'ibkr' | 'dxfeed' | 'thor' | 'ig' | 'etp'

type ConnectionContext = {
  system_name?: string
  gateway_id?: string
  gateway_label?: string
  environment?: string
  source_ui?: string
  prop_firm_id?: string
  legacy_oauth_bridge?: boolean
}

export function connectionEventProperties(
  platform: ConnectionPlatform,
  step: ConnectionStep,
  context: ConnectionContext = {},
  errorCode?: ConnectionErrorCode,
) {
  return {
    service: platform,
    platform,
    source: 'connections_page',
    step,
    error_code: asConnectionErrorCode(errorCode),
    system_name: context.system_name,
    gateway_id: context.gateway_id,
    gateway_label: context.gateway_label,
    environment: context.environment,
    source_ui: context.source_ui,
    prop_firm_id: context.prop_firm_id,
    legacy_oauth_bridge: context.legacy_oauth_bridge,
  }
}
