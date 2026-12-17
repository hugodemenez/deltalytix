import { EventEmitter } from 'node:events'
import path from 'node:path'
import protobuf from 'protobufjs'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { fetchAvailableSystems, RithmicProtocolClient } from './client'
import { RithmicTemplateId } from './templates'

const { onSocket } = vi.hoisted(() => ({ onSocket: vi.fn() }))

vi.mock('ws', () => ({
  default: class extends EventEmitter {
    static OPEN = 1
    readyState = 1
    send = vi.fn()
    close = vi.fn()
    terminate = vi.fn()

    constructor() {
      super()
      onSocket(this)
    }
  },
}))

const gateway = 'wss://rithmic.example.test'
type Socket = EventEmitter & { send: ReturnType<typeof vi.fn>; terminate: ReturnType<typeof vi.fn> }
let response: Buffer

beforeAll(async () => {
  const root = await protobuf.load(path.resolve('lib/rithmic-protocol/proto/response_rithmic_system_info.proto'))
  const type = root.lookupType('rti.ResponseRithmicSystemInfo')
  response = Buffer.from(type.encode(type.create({
    templateId: RithmicTemplateId.RITHMIC_SYSTEM_INFO_RESPONSE,
    rpCode: ['0'],
    systemName: ['Rithmic 01'],
  })).finish())

  // Warm the filesystem-backed protobuf loader before timing socket activity.
  onSocket.mockImplementation((socket: Socket) => queueMicrotask(() => socket.emit('open')))
  const client = new RithmicProtocolClient()
  await client.connect(gateway)
  await client.disconnect()
})

afterEach(() => {
  vi.useRealTimers()
  onSocket.mockReset()
})

describe('Rithmic system discovery deadlines', () => {
  it('starts on websocket open and returns the broker systems', async () => {
    onSocket.mockImplementation((socket: Socket) => {
      socket.send.mockImplementation(() => queueMicrotask(() => socket.emit('message', response)))
      queueMicrotask(() => socket.emit('open'))
    })

    await expect(fetchAvailableSystems(gateway, Date.now() + 5_000))
      .resolves.toMatchObject({ systems: ['Rithmic 01'] })
  })

  it('terminates the socket at the deadline when the handshake stalls', async () => {
    vi.useFakeTimers()
    const result = fetchAvailableSystems(gateway, Date.now() + 5_000)
    const assertion = expect(result).rejects.toMatchObject({
      code: 'BROKER_TIMEOUT',
      upstreamCode: 'RITHMIC_SOCKET_TIMEOUT',
    })
    await vi.advanceTimersByTimeAsync(5_000)
    await assertion
    expect(onSocket.mock.calls[0][0].terminate).toHaveBeenCalledOnce()
  })

  it('uses the remainder of the same deadline to wait for system info', async () => {
    vi.useFakeTimers()
    onSocket.mockImplementation((socket: Socket) => setTimeout(() => socket.emit('open'), 4_900))

    const result = fetchAvailableSystems(gateway, Date.now() + 5_000)
    const assertion = expect(result).rejects.toThrow('Timed out waiting for Rithmic message after 100ms')
    await vi.advanceTimersByTimeAsync(5_000)
    await assertion
    expect(onSocket.mock.calls[0][0].send).toHaveBeenCalledOnce()
  })
})
