// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getAllRithmicData, saveRithmicData } from '@/lib/rithmic-storage'
import { RithmicSyncConnection } from './rithmic-sync-connection'

const mocks = vi.hoisted(() => ({ authenticate: vi.fn(), store: vi.fn(), connect: vi.fn() }))
vi.mock('./actions', () => ({ setRithmicSynchronization: mocks.store }))
vi.mock('./rithmic-credentials-manager', () => ({ RithmicCredentialsManager: () => null }))
vi.mock('@/store/user-store', () => ({
  useUserStore: (select: (state: { user: { id: string } }) => unknown) => select({ user: { id: 'test-user' } }),
}))
vi.mock('@/context/rithmic-sync-context', () => ({
  useRithmicSyncContext: () => ({
    connect: mocks.connect,
    authenticateAndGetAccounts: mocks.authenticate,
    calculateStartDate: () => '2025-03-10',
    isConnected: false,
    disconnect: vi.fn(),
    handleMessage: vi.fn(),
  }),
}))
vi.mock('@/locales/client', () => ({ useI18n: () => (key: string) => key }))
vi.mock('../../components/connection-csv-fallback', () => ({
  ConnectionCsvFallback: ({ code }: { code: string }) => <div role="alert">{code}</div>,
}))

afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.unstubAllGlobals()
})

describe('legacy Rithmic connection save', () => {
  it('keeps existing credentials on failure and merges them after a successful retry', async () => {
    const firstSave = Promise.withResolvers<void>()
    mocks.store.mockReturnValueOnce(firstSave.promise).mockResolvedValueOnce(undefined)
    mocks.authenticate.mockResolvedValue({
      success: true,
      accounts: [{ account_id: 'new-account', fcm_id: 'FCM' }],
      token: 'test-token',
      websocket_url: 'wss://rithmic.example.test',
    })
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      success: true,
      servers: { 'Rithmic Paper Trading': ['Chicago Area'] },
    })))

    for (const id of ['previous-1', 'previous-2']) {
      saveRithmicData({
        id,
        credentials: { username: 'test-login', password: 'old-password', server_type: 'Rithmic Paper Trading', location: 'Chicago Area' },
        selectedAccounts: [id],
        lastSyncTime: '2025-03-10T00:00:00Z',
      })
    }
    const original = getAllRithmicData()
    const { container } = render(<RithmicSyncConnection
      setIsOpen={vi.fn()}
      initialShowCredentialsManager={false}
      initialUsername="test-login"
    />)
    await waitFor(() => expect(fetch).toHaveBeenCalled())
    fireEvent.change(screen.getByLabelText('rithmic.passwordLabel'), { target: { value: 'new-password' } })
    fireEvent.submit(container.querySelector('form')!)

    fireEvent.click(await screen.findByRole('button', { name: 'rithmic.startProcessing.all' }))
    expect(mocks.store).toHaveBeenCalledOnce()
    expect(getAllRithmicData()).toEqual(original)
    await act(async () => firstSave.reject(new Error('database unavailable')))
    expect((await screen.findByRole('alert')).textContent).toBe('STORAGE_FAILED')
    expect(getAllRithmicData()).toEqual(original)
    expect(mocks.connect).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'rithmic.startProcessing.all' }))
    await waitFor(() => expect(mocks.connect).toHaveBeenCalledOnce())
    expect(Object.values(getAllRithmicData())).toEqual([
      expect.objectContaining({
        credentials: expect.objectContaining({ password: 'new-password' }),
        linkedAccounts: expect.arrayContaining(['new-account']),
      }),
    ])
  })
})
