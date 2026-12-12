/**
 * @fileoverview What the gateway and the transport leave behind once a socket is admitted, refused or gone: the socket is
 * let through, its place is given back and nothing of it stays held.
 * @layer transport
 */
import 'reflect-metadata'
import { Logger } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import {
  AuthenticationGate,
  ConnectionRegistry,
  REALTIME_AUTHENTICATOR_TOKEN,
  REALTIME_HOOKS_TOKEN,
  REALTIME_OPTIONS_TOKEN,
  RoomRegistry
} from '@bymax-one/nest-realtime/internal'
import type { BymaxRealtimeModuleOptions } from '@bymax-one/nest-realtime/internal'
import { RealtimeGateway } from './realtime.gateway'
import { WebSocketTransport } from './websocket.transport'

type Next = (err?: Error) => void

function makeSocket() {
  return {
    id: 'sock-1',
    handshake: { address: '127.0.0.1', auth: {}, headers: {}, query: {} },
    conn: { once: jest.fn(), off: jest.fn() },
    join: jest.fn(async () => undefined),
    disconnect: jest.fn(),
    emit: jest.fn()
  }
}

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined)
})

afterEach(() => jest.restoreAllMocks())

describe('RealtimeGateway', () => {
  async function setup(authenticate: jest.Mock) {
    const release = jest.fn()
    const transport = {
      setServer: jest.fn(),
      admit: () => ({ release, renew: jest.fn() }),
      authenticate,
      registerSocket: jest.fn().mockResolvedValue(undefined),
      shuttingDown: false
    }
    const module = await Test.createTestingModule({
      providers: [
        RealtimeGateway,
        { provide: WebSocketTransport, useValue: transport },
        { provide: REALTIME_OPTIONS_TOKEN, useValue: {} as BymaxRealtimeModuleOptions }
      ]
    }).compile()
    const gateway = module.get(RealtimeGateway)
    const server = { use: jest.fn() }
    gateway.afterInit(server as never)
    const middleware = server.use.mock.calls[0]?.[0] as (s: unknown, next: Next) => Promise<void>
    return { gateway, middleware, release }
  }

  // Scenario: a handshake is authenticated and then connected. Expected: the middleware lets it through with no error,
  // and the gateway keeps no place for it once the connection has taken it.
  it('lets an authenticated socket through and keeps nothing of its handshake', async () => {
    const { gateway, middleware } = await setup(jest.fn().mockResolvedValue({ userId: 'u1' }))
    const socket = makeSocket()
    const next = jest.fn()

    await middleware(socket, next)
    await gateway.handleConnection(socket as never)

    expect(next.mock.calls).toEqual([[]])
    expect((Reflect.get(gateway, 'tickets') as WeakMap<object, unknown>).has(socket)).toBe(false)
  })

  // Scenario: a socket that went through no middleware is refused by the authenticator. Expected: it is disconnected and
  // its place is given back.
  it('gives the place back when the connection is refused', async () => {
    const { gateway, release } = await setup(jest.fn().mockResolvedValue(null))
    const socket = makeSocket()

    await gateway.handleConnection(socket as never)

    expect(socket.disconnect).toHaveBeenCalledWith(true)
    expect(release).toHaveBeenCalledTimes(1)
  })

  // Scenario: the authenticator fails for a socket that went through no middleware. Expected: its place is given back.
  it('gives the place back when authentication fails', async () => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
    const { gateway, release } = await setup(jest.fn().mockRejectedValue(new Error('down')))

    await gateway.handleConnection(makeSocket() as never)

    expect(release).toHaveBeenCalledTimes(1)
  })
})

describe('WebSocketTransport', () => {
  // Scenario: a registered socket is unregistered. Expected: it is in no room any more.
  it('takes a socket that is gone out of every room', async () => {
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
    const transport = module.get(WebSocketTransport)
    const left = jest.spyOn(module.get(RoomRegistry), 'leaveAll')
    await transport.registerSocket(makeSocket() as never, { userId: 'u1' })

    await transport.unregisterSocket('sock-1')

    expect(left).toHaveBeenCalledWith('sock-1')
  })
})
