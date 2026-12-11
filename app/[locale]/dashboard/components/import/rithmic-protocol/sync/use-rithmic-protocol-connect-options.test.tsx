// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { listRithmicProtocolGateways, listRithmicProtocolSystems } from './actions'
import { useRithmicProtocolConnectOptions } from './use-rithmic-protocol-connect-options'

vi.mock('./actions', () => ({
  listRithmicProtocolGateways: vi.fn(),
  listRithmicProtocolSystems: vi.fn(),
}))

function options(gatewayId: string, systems: string[], usedFallback = false) {
  return { gatewayId, systems, usedFallback, gatewayUri: 'wss://rithmic.example.test' }
}

afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

describe('Rithmic picker discovery', () => {
  it('loads the default gateway, clears stale selections and retries a fallback', async () => {
    const gateways = [
      { id: 'core', label: 'Chicago', environment: 'production' as const },
      { id: 'nyc', label: 'New York', environment: 'production' as const },
    ]
    vi.mocked(listRithmicProtocolGateways).mockResolvedValue({ gateways, defaultGatewayId: 'core' })
    const nyc = Promise.withResolvers<ReturnType<typeof options>>()
    vi.mocked(listRithmicProtocolSystems)
      .mockResolvedValueOnce(options('core', ['Core system']))
      .mockReturnValueOnce(nyc.promise)
      .mockResolvedValueOnce(options('nyc', ['New York system']))

    const { result } = renderHook(() => useRithmicProtocolConnectOptions())
    expect(result.current.loadingGateways).toBe(true)
    await waitFor(() => expect(result.current.systems).toEqual(['Core system']))
    expect(result.current.gatewayId).toBe('core')
    act(() => result.current.setSystemName('Core system'))
    expect(result.current.systemName).toBe('Core system')

    act(() => result.current.setGatewayId('nyc'))
    expect(result.current.loadingSystems).toBe(true)
    expect(result.current.systemName).toBe('')
    expect(result.current.systems).toEqual([])

    await act(async () => nyc.resolve(options('nyc', ['Rithmic 01'], true)))
    expect(result.current.usedFallback).toBe(true)
    expect(result.current.systemName).toBe('')
    act(() => result.current.retrySystems())
    expect(result.current.loadingSystems).toBe(true)
    await waitFor(() => expect(result.current.systems).toEqual(['New York system']))
    expect(result.current.usedFallback).toBe(false)
    expect(listRithmicProtocolSystems).toHaveBeenNthCalledWith(3, 'nyc')
  })

  it('ignores a discovery response for a gateway the user has left', async () => {
    vi.mocked(listRithmicProtocolGateways).mockResolvedValue({
      gateways: [
        { id: 'core', label: 'Chicago', environment: 'production' },
        { id: 'nyc', label: 'New York', environment: 'production' },
      ],
      defaultGatewayId: 'core',
    })
    const core = Promise.withResolvers<ReturnType<typeof options>>()
    vi.mocked(listRithmicProtocolSystems)
      .mockReturnValueOnce(core.promise)
      .mockResolvedValueOnce(options('nyc', ['New York system']))
    const { result } = renderHook(() => useRithmicProtocolConnectOptions())
    await waitFor(() => expect(listRithmicProtocolSystems).toHaveBeenCalledWith('core'))
    act(() => result.current.setGatewayId('nyc'))
    await waitFor(() => expect(result.current.systems).toEqual(['New York system']))
    act(() => result.current.setSystemName('New York system'))

    await act(async () => core.resolve(options('core', ['Core system'])))
    expect(result.current.systems).toEqual(['New York system'])
    expect(result.current.systemName).toBe('New York system')
  })
})
