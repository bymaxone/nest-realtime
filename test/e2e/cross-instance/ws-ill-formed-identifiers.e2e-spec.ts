/**
 * @fileoverview An identifier that is not well-formed UTF-16, with two instances over
 * `@socket.io/redis-adapter`: the call is refused before anything reaches the adapter, so no
 * connection is addressed. Against a real Redis. Needs `REDIS_URL`.
 * @layer e2e
 */
import 'reflect-metadata'
import type { AddressInfo } from 'node:net'
import { Logger } from '@nestjs/common'
import type { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import Redis from 'ioredis'
import { io as ioClient } from 'socket.io-client'
import type { Socket as ClientSocket } from 'socket.io-client'
import { BymaxRealtimeWebSocketModule } from '../../../src/websocket/realtime-websocket.module'
import { RealtimeService } from '../../../src/server/services/realtime.service'
import { RealtimeIoAdapter } from '../../../src/websocket/transports/websocket/realtime-io-adapter'

const REDIS_URL = process.env['REDIS_URL']
if (!REDIS_URL) throw new Error('REDIS_URL is required for the ill-formed identifier suite')

/** Two well-formed names a connection may hold, and an identifier that is not well-formed. */
const SUPPLEMENTARY = '\u{10000}'
const REPLACEMENT = '�'
const ILL_FORMED = '\uD800'

const clients: Redis[] = []
const sockets: ClientSocket[] = []
const apps: INestApplication[] = []

/** Boot one instance on the shared Redis; a client names its tenant, user and room in the query. */
async function instance(): Promise<{ port: number; service: RealtimeService }> {
  const pubClient = new Redis(REDIS_URL as string)
  clients.push(pubClient)
  const module = await Test.createTestingModule({
    imports: [
      BymaxRealtimeWebSocketModule.forRoot({
        transport: 'websocket',
        authenticator: {
          authenticate: async (context) => ({
            userId: String(context.query['user']),
            tenantId: String(context.query['tenant']),
            rooms: [String(context.query['room'])]
          })
        },
        websocket: { redisAdapter: { pubClient } }
      })
    ]
  }).compile()
  const app = module.createNestApplication()
  app.useWebSocketAdapter(new RealtimeIoAdapter(app))
  await app.listen(0)
  apps.push(app)
  return {
    port: (app.getHttpServer().address() as AddressInfo).port,
    service: app.get(RealtimeService)
  }
}

/** Connect a client under `name` (its tenant, user and room all spell it) and wait until it is announced. */
async function connect(port: number, name: string): Promise<ClientSocket> {
  const socket = ioClient(`http://127.0.0.1:${port}`, {
    transports: ['websocket'],
    reconnection: false,
    query: { user: `u-${name}`, tenant: `t-${name}`, room: `r-${name}` }
  })
  sockets.push(socket)
  await new Promise<void>((resolve) => socket.once('connection:established', () => resolve()))
  return socket
}

/** The events a socket receives, in order. */
function recording(socket: ClientSocket, ...events: string[]): string[] {
  const seen: string[] = []
  for (const event of events) socket.on(event, () => seen.push(event))
  return seen
}

/** Resolve when `socket` receives `event`. */
function delivery(socket: ClientSocket, event: string): Promise<void> {
  return new Promise((resolve) => socket.once(event, () => resolve()))
}

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined)
})

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.disconnect()
  for (const app of apps.splice(0)) await app.close()
  for (const redis of clients.splice(0)) redis.disconnect()
})

describe('an identifier with an unpaired surrogate across instances', () => {
  const calls: [string, (service: RealtimeService) => Promise<void>, string][] = [
    [
      'emitToTenant',
      (service) => service.emitToTenant(`t-${ILL_FORMED}`, 'unexpected', {}),
      'tenantId'
    ],
    ['emitToUser', (service) => service.emitToUser(`u-${ILL_FORMED}`, 'unexpected', {}), 'userId'],
    ['emitToRoom', (service) => service.emitToRoom(`r-${ILL_FORMED}`, 'unexpected', {}), 'roomId']
  ]

  // Scenario: instance B holds a connection under a supplementary-plane name and another under
  // U+FFFD, and instance A addresses an ill-formed name. Expected: the call is
  // refused with REALTIME_AUTH_FAILED and neither connection receives it, while a call that is
  // well-formed, sent afterwards on the same Redis connection, still arrives.
  it.each(calls)(
    '%s on A is refused and reaches no connection on B',
    async (_name, call, field) => {
      const a = await instance()
      const b = await instance()
      const decoded = await connect(b.port, SUPPLEMENTARY)
      const replacement = await connect(b.port, REPLACEMENT)
      const decodedSeen = recording(decoded, 'unexpected')
      const replacementSeen = recording(replacement, 'unexpected')
      const arrived = delivery(replacement, 'still:here')

      const outcome = await call(a.service).then(
        () => 'sent',
        (error: unknown) => error
      )
      await a.service.emitToTenant(`t-${REPLACEMENT}`, 'still:here', {})
      await arrived

      expect(decodedSeen).toStrictEqual([])
      expect(replacementSeen).toStrictEqual([])
      expect(outcome).toMatchObject({
        code: 'REALTIME_AUTH_FAILED',
        message: expect.stringContaining(`\`${field}\` must be well-formed UTF-16`) as unknown
      })
    }
  )

  // Scenario: the same instance revokes a user whose name is ill-formed. Expected: refused, and the
  // connected users stay connected.
  it('disconnectUser on A is refused and closes no connection on B', async () => {
    const a = await instance()
    const b = await instance()
    const decoded = await connect(b.port, SUPPLEMENTARY)
    const replacement = await connect(b.port, REPLACEMENT)
    const arrived = delivery(replacement, 'still:here')

    const outcome = await a.service.disconnectUser(`u-${ILL_FORMED}`).then(
      () => 'sent',
      (error: unknown) => error
    )
    await a.service.emitToTenant(`t-${REPLACEMENT}`, 'still:here', {})
    await arrived

    expect(decoded.connected).toBe(true)
    expect(replacement.connected).toBe(true)
    expect(outcome).toMatchObject({ code: 'REALTIME_AUTH_FAILED' })
  })

  // Scenario: a connection under a well-formed U+FFFD name. Expected: it is admitted and an emit to
  // that name reaches it, so the refusal is not a refusal of the replacement character.
  it('still delivers to a name that holds U+FFFD', async () => {
    const a = await instance()
    const b = await instance()
    const replacement = await connect(b.port, REPLACEMENT)
    const arrived = delivery(replacement, 'ok')

    await a.service.emitToTenant(`t-${REPLACEMENT}`, 'ok', {})

    await arrived
  })
})
