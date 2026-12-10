/**
 * @fileoverview What each check of the built-ins keeps from happening on the WebSocket side: with one replaced, no room
 * is recorded, no revocation fans out, no answer of the client is waited on and no boot is let through.
 * @layer transport
 */
import 'reflect-metadata'
import { Test } from '@nestjs/testing'
import { IoAdapter } from '@nestjs/platform-socket.io'
import {
  AuthenticationGate,
  ConnectionRegistry,
  REALTIME_AUTHENTICATOR_TOKEN,
  REALTIME_HOOKS_TOKEN,
  REALTIME_OPTIONS_TOKEN,
  RoomRegistry
} from '@bymax-one/nest-realtime/internal'
import type { BymaxRealtimeModuleOptions } from '@bymax-one/nest-realtime/internal'
import { replaceABuiltin, underReplacement } from '../../../../test/support/replaced-builtin'
import { AdapterBootWindow } from './adapter-boot-window'
import { RealtimeIoAdapter, awaitAdapterBoot } from './realtime-io-adapter'
import { WebSocketTransport } from './websocket.transport'

// The Redis adapter's constructor is replaced, so the subscriber stand-in below is all it is given.
jest.mock('@socket.io/redis-adapter', () => ({ createAdapter: jest.fn().mockReturnValue({}) }), {
  virtual: true
})

const REFUSED = { code: 'REALTIME_TRANSPORT_UNAVAILABLE' }

let restore: (() => void) | undefined

afterEach(() => {
  restore?.()
  restore = undefined
  jest.restoreAllMocks()
})

/** A transport with its real registries, as the module wires it. */
async function build() {
  const module = await Test.createTestingModule({
    providers: [
      WebSocketTransport,
      ConnectionRegistry,
      RoomRegistry,
      AuthenticationGate,
      { provide: REALTIME_AUTHENTICATOR_TOKEN, useValue: { authenticate: async () => null } },
      { provide: REALTIME_HOOKS_TOKEN, useValue: {} },
      { provide: REALTIME_OPTIONS_TOKEN, useValue: {} }
    ]
  }).compile()
  return { transport: module.get(WebSocketTransport), rooms: module.get(RoomRegistry) }
}

describe('WebSocketTransport, with a built-in replaced', () => {
  // Scenario: a built-in is replaced during the socket's last join. Expected: nothing is recorded in the registry.
  it('records no room once the socket joins are done', async () => {
    const { transport, rooms } = await build()
    const recorded = jest.spyOn(rooms, 'join')
    let joins = 0
    const socket = {
      id: 'sock-1',
      handshake: { address: '127.0.0.1', headers: {} },
      join: async (): Promise<void> => {
        joins += 1
        if (joins === 2) restore = replaceABuiltin()
      },
      disconnect: () => undefined
    }

    let failure: unknown
    try {
      await transport.registerSocket(socket as never, { userId: 'u1' })
    } catch (error) {
      failure = error
    }

    expect(failure).toMatchObject(REFUSED)
    expect(recorded).not.toHaveBeenCalled()
  })

  // Scenario: a user is revoked while a built-in is replaced. Expected: refused, and no room is told to close.
  it('does not fan a revocation out', async () => {
    const { transport } = await build()
    const server = { in: jest.fn().mockReturnValue({ disconnectSockets: jest.fn() }) }
    transport.setServer(server as never)

    const failure = await underReplacement(() => transport.disconnectUser('u1'))

    expect(failure).toMatchObject(REFUSED)
    expect(server.in).not.toHaveBeenCalled()
  })
})

describe('AdapterBootWindow, with a built-in replaced', () => {
  // Scenario: a command whose answer is not a promise is tracked. Expected: its `then` is never called, and the window
  // counts the command as over, so the boot does not wait out its deadline.
  it('does not wait on the answer', async () => {
    const then = jest.fn()
    restore = replaceABuiltin()
    const window = new AdapterBootWindow('RealtimeIoAdapter')

    window.track('SUBSCRIBE', { then })
    window.seal()
    await window.ended
    await new Promise((resolve) => setImmediate(resolve))

    expect(then).not.toHaveBeenCalled()
  })
})

describe('the adapter boot window of a server', () => {
  /** A server whose Redis adapter is installed, over a subscriber whose commands all succeed. */
  function install() {
    jest.spyOn(IoAdapter.prototype, 'createIOServer').mockImplementation(
      () =>
        ({
          adapter: jest.fn(),
          close: jest.fn().mockResolvedValue(undefined),
          of: jest.fn().mockReturnValue({ on: jest.fn() }),
          on: jest.fn()
        }) as never
    )
    const ok = (): Promise<number> => Promise.resolve(1)
    const sub = {
      quit: jest.fn(ok),
      disconnect: jest.fn(),
      subscribe: jest.fn(ok),
      psubscribe: jest.fn(ok),
      unsubscribe: jest.fn(ok),
      punsubscribe: jest.fn(ok)
    }
    const pubClient = { duplicate: jest.fn().mockReturnValue(sub) }
    const options = { websocket: { redisAdapter: { pubClient } } } as BymaxRealtimeModuleOptions
    const app = { get: (token: symbol) => (token === REALTIME_OPTIONS_TOKEN ? options : undefined) }
    const adapter = new RealtimeIoAdapter(app as never)
    return { adapter, server: adapter.createIOServer(0) as unknown }
  }

  // Scenario: the boot is awaited while a built-in is replaced. Expected: it is refused.
  it('does not let the boot through', async () => {
    const { adapter, server } = install()

    const failure = await underReplacement(() => awaitAdapterBoot(server))
    await adapter.dispose()

    expect(failure).toMatchObject(REFUSED)
  })

  // Scenario: every command of the install is answered at once. Expected: the window is over with them, without its
  // timer having to run.
  it('ends with the answers of the install', async () => {
    jest.useFakeTimers()
    const { adapter, server } = install()
    let through = false

    void awaitAdapterBoot(server).then(() => {
      through = true
    })
    await jest.advanceTimersByTimeAsync(0)

    expect(through).toBe(true)
    await adapter.dispose()
    jest.useRealTimers()
  })

  // Scenario: the adapter is disposed twice. Expected: the second call has no window left to end.
  it('keeps no window after the adapter is disposed', async () => {
    const { adapter } = install()
    await adapter.dispose()
    const ended = jest.spyOn(AdapterBootWindow.prototype, 'end')

    await adapter.dispose()

    expect(ended).not.toHaveBeenCalled()
  })
})
