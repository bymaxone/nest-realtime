/**
 * @fileoverview End-to-end test of the reauthentication notice over real sockets.
 * @layer e2e
 *
 * The React hook reports `closeReason: 'reauthentication_failed'` when the notice names its socket's id, so the
 * server must name the id the client holds, and the notice must arrive before the drop.
 */
import 'reflect-metadata'
import type { AddressInfo } from 'node:net'
import type { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { io as ioClient } from 'socket.io-client'
import type { Socket as ClientSocket } from 'socket.io-client'
import { BymaxRealtimeWebSocketModule } from '../../src/websocket/realtime-websocket.module'
import { RealtimeIoAdapter } from '../../src/websocket/transports/websocket/realtime-io-adapter'
import { ReauthenticationService } from '../../src/server/services/reauthentication.service'

/** Wait until the predicate holds, polling, or fail with the label after the timeout. */
async function until(label: string, predicate: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

const clients: ClientSocket[] = []
let app: INestApplication

afterEach(async () => {
  for (const socket of clients.splice(0)) socket.disconnect()
  await app.close()
})

/** Boot an application whose `revalidate` refuses the sockets that joined with `drop=yes`, and answer its port. */
async function boot(): Promise<number> {
  const module = await Test.createTestingModule({
    imports: [
      BymaxRealtimeWebSocketModule.forRoot({
        transport: 'websocket',
        authenticator: {
          authenticate: async (context) => ({
            userId: 'u1',
            metadata: { drop: context.query['drop'] === 'yes' }
          }),
          revalidate: async (_connectionId, auth) => auth.metadata?.['drop'] !== true
        },
        reauthenticationPolicy: { intervalSeconds: 3_600, onFailure: 'event', cacheTtlMs: 0 }
      })
    ]
  }).compile()
  app = module.createNestApplication()
  app.useWebSocketAdapter(new RealtimeIoAdapter(app))
  await app.listen(0)
  return (app.getHttpServer().address() as AddressInfo).port
}

/** Join, recording in order the connection each notice names and the drop of the socket itself. */
async function connect(port: number, drop: 'yes' | 'no') {
  const socket = ioClient(`http://localhost:${port}`, {
    transports: ['websocket'],
    reconnection: false,
    query: { drop }
  })
  clients.push(socket)
  const seen: unknown[] = []
  socket.on('connection:reauthentication-failed', (notice: { connectionId: string }) => {
    seen.push(notice.connectionId)
  })
  socket.on('disconnect', () => seen.push('disconnect'))
  await new Promise<void>((resolve, reject) => {
    socket.once('connection:established', () => resolve())
    socket.once('connect_error', reject)
  })
  return { socket, seen, id: socket.id }
}

// Scenario: two sockets of one user, and only the first fails revalidation. Expected: both receive the notice naming
// the first socket's own id, the first receives it before its drop, and the second stays connected.
it('names the dropped socket by the id its client holds, before dropping it', async () => {
  const port = await boot()
  const dropped = await connect(port, 'yes')
  const kept = await connect(port, 'no')

  await app.get(ReauthenticationService).runCycle()
  await until(
    'the drop and the second notice',
    () => dropped.seen.length === 2 && kept.seen.length === 1
  )

  expect(dropped.seen).toEqual([dropped.id, 'disconnect'])
  expect(kept.seen).toEqual([dropped.id])
  expect(kept.socket.connected).toBe(true)
})
