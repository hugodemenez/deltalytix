'use client'

import { useEffect, useState } from 'react'
import {
  RITHMIC_PROTOCOL_CORE_GATEWAY_ID,
  RITHMIC_PROTOCOL_GATEWAYS,
  getFallbackSystems,
  type RithmicProtocolEnvironment,
} from '@/lib/rithmic-protocol/systems'
import {
  listRithmicProtocolGateways,
  listRithmicProtocolSystems,
} from './actions'

export interface RithmicProtocolGatewayOption {
  id: string
  label: string
  environment: RithmicProtocolEnvironment
}

const INITIAL_GATEWAYS: RithmicProtocolGatewayOption[] =
  RITHMIC_PROTOCOL_GATEWAYS.filter(
    (gateway) => gateway.environment === 'production',
  ).map(({ id, label, environment }) => ({ id, label, environment }))

/**
 * Loads the connect points a user may pick, then probes the selected one with
 * `RequestRithmicSystemInfo` for its system names. Both lists come from the
 * server so UAT stays available on dev without leaking into production.
 */
export function useRithmicProtocolConnectOptions(enabled = true) {
  const [gateways, setGateways] =
    useState<RithmicProtocolGatewayOption[]>(INITIAL_GATEWAYS)
  const [gatewayId, updateGatewayId] = useState('')
  const [resolved, setResolved] = useState<{
    gatewayId: string
    systems: string[]
    usedFallback: boolean
  } | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [systemName, setSystemName] = useState('')
  const [loadingGateways, setLoadingGateways] = useState(enabled)
  const currentOptions = resolved?.gatewayId === gatewayId ? resolved : null
  const systems = currentOptions?.systems ?? []
  const loadingSystems = enabled && Boolean(gatewayId) && !currentOptions

  function setGatewayId(id: string) {
    if (id === gatewayId) return
    setSystemName('')
    setResolved(null)
    updateGatewayId(id)
  }

  function retrySystems() {
    setSystemName('')
    setResolved(null)
    setAttempt((current) => current + 1)
  }

  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    void (async () => {
      try {
        setLoadingGateways(true)
        const result = await listRithmicProtocolGateways()
        if (cancelled) return
        if (result.gateways.length === 0) {
          updateGatewayId((current) => current || RITHMIC_PROTOCOL_CORE_GATEWAY_ID)
          return
        }
        setGateways(result.gateways)
        updateGatewayId((current) =>
          result.gateways.some((gateway) => gateway.id === current)
            ? current
            : result.defaultGatewayId,
        )
      } catch {
        if (!cancelled) updateGatewayId((current) => current || RITHMIC_PROTOCOL_CORE_GATEWAY_ID)
      } finally {
        if (!cancelled) setLoadingGateways(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [enabled])

  useEffect(() => {
    if (!enabled || !gatewayId) return
    let cancelled = false
    void (async () => {
      try {
        const result = await listRithmicProtocolSystems(gatewayId)
        if (cancelled) return
        if (result.gatewayId === gatewayId && result.systems.length > 0) {
          setResolved(result)
          return
        }
      } catch {
        // The server action itself can fail before returning its fallback.
      }
      if (!cancelled) setResolved({ gatewayId, systems: getFallbackSystems(gatewayId), usedFallback: true })
    })()
    return () => {
      cancelled = true
    }
  }, [enabled, gatewayId, attempt])

  return {
    gateways,
    gatewayId,
    setGatewayId,
    systems,
    systemName: systems.includes(systemName) ? systemName : '',
    setSystemName,
    loadingGateways,
    loadingSystems,
    usedFallback: currentOptions?.usedFallback ?? false,
    retrySystems,
  }
}
