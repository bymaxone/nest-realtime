/**
 * @fileoverview WebSocket revocation across instances through `@socket.io/redis-adapter`: a call on
 * one instance closes sockets another holds. Against a real Redis, because `ioredis-mock` does not
 * carry the adapter's disconnect request. Needs `REDIS_URL`.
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
if (!REDIS_URL) throw new Error('REDIS_URL is required for the revocation suite')

const clients: Redis[] = []
const sockets: ClientSocket[] = []
const apps: INestApplication[] = []

/** Boot one instance on the shared Redis; a client names its user in the query. */
async function instance(): Promise<{ port: number; service: RealtimeService }> {
  const pubClient = new Redis(REDIS_URL as string)
  clients.push(pubClient)
  const module = await Test.createTestingModule({
    imports: [
      BymaxRealtimeWebSocketModule.forRoot({
        transport: 'websocket',
        authenticator: {
          authenticate: async (context) => ({ userId: String(context.query['user']) })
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

/** Connect a client of `user` and wait until the instance has announced it. */
async function connect(port: number, user: string): Promise<ClientSocket> {
  const socket = ioClient(`http://127.0.0.1:${port}`, {
    transports: ['websocket'],
    reconnection: false,
    query: { user }
  })
  sockets.push(socket)
  await new Promise<void>((resolve) => socket.once('connection:established', () => resolve()))
  return socket
}

/** Instance A, and a socket of `u1` and one of `u2` held by instance B. */
async function twoUsersOnB(): Promise<{
  service: RealtimeService
  target: ClientSocket
  other: ClientSocket
}> {
  const a = await instance()
  const b = await instance()
  return {
    service: a.service,
    target: await connect(b.port, 'u1'),
    other: await connect(b.port, 'u2')
  }
}

/** The reason the client is told its socket closed with. */
function closing(socket: ClientSocket): Promise<string> {
  return new Promise((resolve) => socket.once('disconnect', (reason) => resolve(reason)))
}

/** Resolve when `socket` receives `event`; reject if the server closes the socket first. */
function delivery(socket: ClientSocket, event: string): Promise<void> {
  return new Promise((resolve, reject) => {
    socket.once(event, () => resolve())
    socket.once('disconnect', (reason) => reject(new Error(`closed before ${event}: ${reason}`)))
  })
}

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined)
})

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.disconnect()
  for (const app of apps.splice(0)) await app.close()
  for (const redis of clients.splice(0)) redis.disconnect()
})

describe('WebSocket revocation across instances', () => {
  // Scenario: instance A revokes a connection that only instance B holds. Expected: the server
  // closes that socket and leaves the other one on B connected.
  it('disconnect on A closes a connection held by B', async () => {
    const { service, target, other } = await twoUsersOnB()
    const closed = closing(target)
    const kept = delivery(other, 'still:here')

    await service.disconnect(String(target.id))
    // Published after the revocation on the same Redis connection, so B handles it second.
    await service.emitToUser('u2', 'still:here', {})

    expect(await closed).toBe('io server disconnect')
    await kept
  })

  // Scenario: instance A revokes a user whose socket is on instance B. Expected: that user's
  // socket closes and another user's stays connected.
  it('disconnectUser on A closes that user on B and no one else', async () => {
    const { service, target, other } = await twoUsersOnB()
    const closed = closing(target)
    const kept = delivery(other, 'still:here')

    await service.disconnectUser('u1')
    await service.emitToUser('u2', 'still:here', {})

    expect(await closed).toBe('io server disconnect')
    await kept
  })
})
