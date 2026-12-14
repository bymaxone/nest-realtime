/**
 * @fileoverview End-to-end test of the `./admin` reads over real SSE and WebSocket clients: what each
 * tenant is shown, how rooms are counted on each transport, and the cluster view of two instances.
 * @layer e2e
 */
import 'reflect-metadata'
import type { AddressInfo } from 'node:net'
import type { DynamicModule, INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import IORedisMock from 'ioredis-mock'
import { io as ioClient } from 'socket.io-client'
import { BymaxRealtimeAdminModule } from '../../src/admin/realtime-admin.module'
import type { RealtimeAdminModuleOptions } from '../../src/admin/realtime-admin.module'
import { RealtimeInspectionService } from '../../src/admin/realtime-inspection.service'
import type { BymaxRealtimeModuleOptions } from '../../src/server/interfaces/realtime-module-options.interface'
import { BymaxRealtimeModule } from '../../src/server/realtime.module'
import { RealtimeService } from '../../src/server/services/realtime.service'
import { BymaxRealtimeWebSocketModule } from '../../src/websocket/realtime-websocket.module'
import { RealtimeIoAdapter } from '../../src/websocket/transports/websocket/realtime-io-adapter'

type Transport = BymaxRealtimeModuleOptions['transport']
type Wire = 'sse' | 'websocket'

/** Closers of every client a case opened, run before its applications stop. */
const clients: (() => void)[] = []
const apps: INestApplication[] = []

afterEach(async () => {
  for (const close of clients.splice(0)) close()
  for (const app of apps.splice(0)) await app.close()
})

/** Wait until the predicate holds, polling, or fail with the label after the timeout. */
async function until(label: string, predicate: () => Promise<boolean> | boolean): Promise<void> {
  const deadline = Date.now() + 8_000
  while (!(await predicate())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`)
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

/** The realtime module of a transport, which `sse` takes from the root entry. */
function realtime(transport: Transport): DynamicModule {
  const authenticator: BymaxRealtimeModuleOptions['authenticator'] = {
    authenticate: async (context) => ({
      userId: String(context.query['user']),
      tenantId: String(context.query['tenant'])
    })
  }
  return transport === 'sse'
    ? BymaxRealtimeModule.forRoot({ transport, authenticator })
    : BymaxRealtimeWebSocketModule.forRoot({ transport, authenticator })
}

/** Boot one instance with the admin module and listen. */
async function boot(transport: Transport, admin: RealtimeAdminModuleOptions = {}) {
  const module = await Test.createTestingModule({
    imports: [realtime(transport), BymaxRealtimeAdminModule.forRoot(admin)]
  }).compile()
  const app = module.createNestApplication()
  if (transport !== 'sse') app.useWebSocketAdapter(new RealtimeIoAdapter(app))
  await app.listen(0)
  apps.push(app)
  const origin = `http://localhost:${(app.getHttpServer().address() as AddressInfo).port}`
  return { app, origin, inspection: app.get(RealtimeInspectionService) }
}

/** Open an SSE stream and return the connection id its first frame carries. */
async function openSse(origin: string, user: string, tenant: string): Promise<string> {
  const abort = new AbortController()
  clients.push(() => abort.abort())
  const response = await fetch(`${origin}/realtime/sse?user=${user}&tenant=${tenant}`, {
    signal: abort.signal
  })
  const reader = response.body?.getReader()
  const decoder = new TextDecoder()
  let text = ''
  while (reader !== undefined) {
    const { value, done } = await reader.read()
    if (done) break
    text += decoder.decode(value, { stream: true })
    const id = /"connectionId":"([^"]+)"/.exec(text)?.[1]
    if (id !== undefined) return id
  }
  throw new Error(`no connection:established on the stream: ${text}`)
}

/** Open a WebSocket client and return the connection id the server announces. */
function openWebSocket(origin: string, user: string, tenant: string): Promise<string> {
  const socket = ioClient(origin, {
    transports: ['websocket'],
    reconnection: false,
    query: { user, tenant }
  })
  clients.push(() => socket.disconnect())
  return new Promise((resolve, reject) => {
    socket.once('connection:established', (payload: { connectionId: string }) =>
      resolve(payload.connectionId)
    )
    socket.once('connect_error', reject)
  })
}

const CASES: [Transport, Wire[]][] = [
  ['sse', ['sse']],
  ['websocket', ['websocket']],
  ['both', ['sse', 'websocket']]
]

describe.each(CASES)('admin reads over %s (e2e)', (transport, wires) => {
  // Scenario: two tenants connected on every wire of the transport, one application room they share
  // and one that is the first tenant's alone. Expected: the counts cover every wire; the first
  // tenant is shown its own connections and rooms only, with its own members of the shared room
  // counted and nobody else's, and the platform sees both rooms whole.
  it('counts every wire and keeps the tenants apart', async () => {
    const { app, origin, inspection } = await boot(transport)
    const open = { sse: openSse, websocket: openWebSocket }
    const mine: string[] = []
    const theirs: string[] = []
    for (const wire of wires) {
      mine.push(await open[wire](origin, 'u1', 't1'))
      theirs.push(await open[wire](origin, 'u2', 't2'))
    }
    const service = app.get(RealtimeService)
    for (const id of [...mine, ...theirs]) await service.joinRoom(id, 'resource:doc:shared')
    for (const id of mine) await service.joinRoom(id, 'resource:doc:mine')

    const summary = inspection.getInstanceSummary()
    expect(summary.connections).toEqual({
      total: wires.length * 2,
      sse: wires.includes('sse') ? 2 : 0,
      websocket: wires.includes('websocket') ? 2 : 0
    })
    expect(summary.rooms).toBe(2)
    const listed = inspection.listConnections({ tenantId: 't1' }).items
    expect(listed.map((item) => item.connectionId).sort()).toEqual([...mine].sort())
    const rooms = inspection.listRooms({ tenantId: 't1' }).items.map((room) => room.roomId)
    expect(rooms.sort()).toEqual([
      'resource:doc:mine',
      'resource:doc:shared',
      'tenant:t1',
      'user:u1'
    ])
    expect(inspection.getRoom({ roomId: 'resource:doc:shared', tenantId: 't1' }).members).toBe(
      wires.length
    )
    expect(inspection.getRoom({ roomId: 'tenant:t2', tenantId: 't1' }).members).toBe(0)
    expect(inspection.getRoom({ roomId: 'resource:doc:mine', tenantId: 't1' }).members).toBe(
      wires.length
    )
    expect(inspection.getRoomPlatform({ roomId: 'resource:doc:shared' }).members).toBe(
      wires.length * 2
    )
    expect(inspection.listRoomsPlatform({ prefix: 'resource:' }).items).toHaveLength(2)
  })
})

describe('admin cluster view (e2e)', () => {
  // Scenario: two instances writing to one hash, one connection on each. Expected: either one adds
  // both up, and the one that stops takes its own figures out.
  it('adds two instances up and drops the one that stops', async () => {
    const snapshots = { client: new IORedisMock(), key: 'rt:e2e:snapshots', intervalMs: 1_000 }
    const first = await boot('sse', { snapshots })
    const second = await boot('sse', { snapshots })
    await openSse(first.origin, 'u1', 't1')
    const abortIndex = clients.length
    await openSse(second.origin, 'u2', 't1')

    await until('both instances', async () => {
      const cluster = await first.inspection.getClusterSummary()
      return cluster.instances.length === 2 && cluster.connections.total === 2
    })
    const both = await first.inspection.getClusterSummary()
    expect(both).toMatchObject({ scope: 'cluster', isComplete: true, users: null })

    for (const close of clients.splice(abortIndex)) close()
    apps.splice(apps.indexOf(second.app), 1)
    await second.app.close()

    const after = await first.inspection.getClusterSummary()
    expect(after.instances).toHaveLength(1)
    expect(after.connections.total).toBe(1)
  })
})
