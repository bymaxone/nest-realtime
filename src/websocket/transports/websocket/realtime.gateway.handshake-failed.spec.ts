/**
 * @fileoverview The gateway logs REALTIME_HANDSHAKE_FAILED, under that code, at both of its emit sites.
 * @layer transport
 */
import { Logger } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { REALTIME_OPTIONS_TOKEN } from '@bymax-one/nest-realtime/internal'
import type { BymaxRealtimeModuleOptions } from '@bymax-one/nest-realtime/internal'
import { RealtimeGateway } from './realtime.gateway'
import { WebSocketTransport } from './websocket.transport'

type Next = (error?: Error) => void

function makeSocket() {
  return {
    id: 'sock-1',
    handshake: { address: '1.2.3.4', auth: {}, headers: { cookie: '' }, query: {} },
    conn: { once: jest.fn(), off: jest.fn() },
    disconnect: jest.fn(),
    emit: jest.fn(),
    join: jest.fn().mockResolvedValue(undefined)
  }
}

describe('RealtimeGateway: REALTIME_HANDSHAKE_FAILED', () => {
  let gateway: RealtimeGateway
  let transport: {
    setServer: jest.Mock
    admit: jest.Mock
    authenticate: jest.Mock
    registerSocket: jest.Mock
    shuttingDown: boolean
  }

  beforeEach(async () => {
    transport = {
      setServer: jest.fn(),
      admit: jest.fn(() => ({ release: jest.fn(), renew: jest.fn() })),
      authenticate: jest.fn(),
      registerSocket: jest.fn().mockResolvedValue(undefined),
      shuttingDown: false
    }
    const module = await Test.createTestingModule({
      providers: [
        RealtimeGateway,
        { provide: WebSocketTransport, useValue: transport },
        { provide: REALTIME_OPTIONS_TOKEN, useValue: { sse: {} } as BymaxRealtimeModuleOptions }
      ]
    }).compile()
    gateway = module.get(RealtimeGateway)
  })

  afterEach(() => jest.restoreAllMocks())

  // The middleware answers a failure that is not a refusal with the generic error, and logs the cause.
  it('is logged by the middleware when the authenticator fails for any other reason', async () => {
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
    transport.authenticate.mockRejectedValue(new Error('authenticator down'))
    const server = { use: jest.fn() }
    gateway.afterInit(server as never)
    const middleware = server.use.mock.calls[0]?.[0] as (s: unknown, next: Next) => Promise<void>
    const next = jest.fn()

    await middleware(makeSocket(), next)

    expect((next.mock.calls[0]?.[0] as Error).message).toBe('Internal Server Error')
    expect(error).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'REALTIME_HANDSHAKE_FAILED',
        message: 'handshake refused',
        socketId: 'sock-1',
        err: expect.objectContaining({ message: 'authenticator down' })
      })
    )
  })

  // handleConnection is the second emit site: a registration that throws disconnects the socket.
  it('is logged by handleConnection when registering the socket throws', async () => {
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
    transport.authenticate.mockResolvedValue({ userId: 'u1', tenantId: 't1', roles: [] })
    transport.registerSocket.mockRejectedValue(new Error('registry broken'))
    const socket = makeSocket()

    await gateway.handleConnection(socket as never)

    expect(socket.disconnect).toHaveBeenCalledWith(true)
    expect(error).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'REALTIME_HANDSHAKE_FAILED',
        message: 'handleConnection threw — disconnecting',
        socketId: 'sock-1',
        err: expect.objectContaining({ message: 'registry broken' })
      })
    )
  })
})
