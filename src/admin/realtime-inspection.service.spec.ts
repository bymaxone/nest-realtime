/**
 * @fileoverview Unit tests for the inspection service over real registries.
 * @layer services
 */
import type { BymaxRealtimeModuleOptions } from '@bymax-one/nest-realtime/internal'
import { expectGenericServiceUnavailable } from '../../test/fixtures/service-unavailable'
import { FakeHash, registries, type RecordSeed } from '../../test/fixtures/admin/admin-records'
import type { ResolvedAdminOptions } from './admin-options'
import { RealtimeInspectionService } from './realtime-inspection.service'
import { SnapshotStore } from './snapshot-store'

const SEEDS: readonly RecordSeed[] = [
  { connectionId: 'a3', userId: 'u2', tenantId: 'a', connectedAt: new Date(3_000) },
  { connectionId: 'a1', userId: 'u1', tenantId: 'a', connectedAt: new Date(1_000), rooms: ['r-a'] },
  {
    connectionId: 'a2',
    userId: 'u1',
    tenantId: 'a',
    transport: 'websocket',
    connectedAt: new Date(2_000),
    rooms: ['shared']
  },
  { connectionId: 'b1', userId: 'u1', tenantId: 'b', rooms: ['shared', 'r-b'] }
]

/** The test emit options of a module that sets none. */
const testEmit = { isBroadcastAllowed: false, maxPayloadBytes: 16_384 }

/** The service over these connections. */
function service(
  seeds = SEEDS,
  admin: ResolvedAdminOptions = { snapshots: undefined, testEmit },
  sink?: object
) {
  const held = registries(seeds)
  const inspection = new RealtimeInspectionService(
    held.reads,
    {
      transport: 'both',
      authenticator: { authenticate: async () => null }
    } as BymaxRealtimeModuleOptions,
    'self',
    admin,
    sink
  )
  return { inspection, ...held }
}

const clustered = (client: FakeHash) =>
  service(SEEDS, { snapshots: { client, key: 'k', intervalMs: 1_000 }, testEmit })

const other = (instanceId: string) => ({
  instanceId,
  connections: { total: 2, sse: 1, websocket: 1 },
  users: 2,
  rooms: 5,
  at: Date.now()
})

describe('RealtimeInspectionService', () => {
  // The summary reads counters; it builds no list, whatever the number of connections.
  it('summarises the instance without listing connections', () => {
    const before = Date.now()
    const { inspection, connections } = service()
    const lists = (['byUser', 'byTenant', 'allByTransport'] as const).map((name) =>
      jest.spyOn(connections, name)
    )
    expect(inspection.getInstanceSummary()).toStrictEqual({
      scope: 'instance',
      instanceId: 'self',
      connections: { total: 4, sse: 3, websocket: 1 },
      users: 2,
      rooms: 3,
      roomsScope: 'instance',
      capacity: { maxConnections: 10_000, used: 4 },
      since: expect.any(Number)
    })
    expect(inspection.getInstanceSummary().since).toBeGreaterThanOrEqual(before)
    for (const list of lists) expect(list).not.toHaveBeenCalled()
  })

  // One tenant's figures hold nothing of another.
  it('summarises one tenant', () => {
    expect(service().inspection.getTenantSummary({ tenantId: 'a' })).toStrictEqual({
      tenantId: 'a',
      connections: { sse: 2, websocket: 1 },
      users: 2,
      scope: 'instance'
    })
  })

  // Oldest first, only the tenant's, narrowed by each filter.
  it('lists the connections of one tenant', () => {
    const { inspection } = service()
    const ids = (params: object) =>
      inspection
        .listConnections({ tenantId: 'a', ...params })
        .items.map((item) => item.connectionId)
    expect(ids({})).toEqual(['a1', 'a2', 'a3'])
    expect(ids({ transport: 'websocket' })).toEqual(['a2'])
    expect(ids({ userId: 'u1' })).toEqual(['a1', 'a2'])
    expect(inspection.listConnections({ tenantId: 'a' }).items[0]?.rooms).toBe(3)
  })

  // Pages partition the listing, and a cursor does not carry to another tenant or filter.
  it('pages the connections and binds the cursor', () => {
    const { inspection } = service()
    const first = inspection.listConnections({ tenantId: 'a', limit: 2 })
    const cursor = first.nextCursor as string
    const second = inspection.listConnections({ tenantId: 'a', limit: 2, cursor })
    expect(second.items.map((item) => item.connectionId)).toEqual(['a3'])
    expect(second.nextCursor).toBeNull()
    for (const params of [{ tenantId: 'b' }, { tenantId: 'a', userId: 'u1' }]) {
      expect(() => inspection.listConnections({ ...params, cursor })).toThrow('`cursor`')
    }
  })

  // The tenant listing leaves out what is shared with another tenant.
  it('lists the rooms of one tenant in order', () => {
    const { inspection } = service()
    const page = inspection.listRooms({ tenantId: 'a', limit: 3 })
    expect(page.items.map((room) => room.roomId)).toEqual(['r-a', 'shared', 'tenant:a'])
    const rest = inspection.listRooms({ tenantId: 'a', cursor: page.nextCursor as string })
    expect(rest.items.map((room) => room.roomId)).toEqual(['user:u1', 'user:u2'])
    expect(() =>
      inspection.listRooms({ tenantId: 'b', cursor: page.nextCursor as string })
    ).toThrow('`cursor`')
  })

  // The platform listing covers every room, narrowed by prefix.
  it('lists the rooms of the instance', () => {
    const { inspection } = service()
    const names = (params: object) =>
      inspection.listRoomsPlatform(params).items.map((room) => room.roomId)
    expect(names({})).toEqual([
      'r-a',
      'r-b',
      'shared',
      'tenant:a',
      'tenant:b',
      'user:u1',
      'user:u2'
    ])
    expect(names({ prefix: 'r-' })).toEqual(['r-a', 'r-b'])
    const first = inspection.listRoomsPlatform({ prefix: 'r-', limit: 1 })
    expect(names({ prefix: 'r-', cursor: first.nextCursor })).toEqual(['r-b'])
    expect(() => inspection.listRoomsPlatform({ cursor: first.nextCursor as string })).toThrow(
      '`cursor`'
    )
  })

  // A room name has no length limit, and a listing has to accept every cursor it issues: names far
  // over the cursor ceiling, sharing their first characters, are each listed once, page by page.
  it('pages through rooms whose names are longer than a cursor may be', () => {
    const shared = 'é'.repeat(5_000)
    const long = [`${shared}-1`, `${shared}-2`, `${shared}-3`]
    const { inspection } = service([
      { connectionId: 'c1', userId: 'u1', tenantId: 'a', rooms: ['r-a', ...long] }
    ])
    type Page = ReturnType<typeof inspection.listRoomsPlatform>
    const walk = (list: (params: { limit: number; cursor?: string }) => Page) => {
      const seen: string[] = []
      let cursor: string | undefined
      do {
        const page = list({ limit: 1, ...(cursor === undefined ? {} : { cursor }) })
        seen.push(...page.items.map((room) => room.roomId))
        cursor = page.nextCursor ?? undefined
      } while (cursor !== undefined && seen.length <= 10)
      return seen
    }
    const expected = ['r-a', 'tenant:a', 'user:u1', ...long].sort()
    expect(walk((params) => inspection.listRoomsPlatform(params)).sort()).toEqual(expected)
    expect(walk((params) => inspection.listRooms({ tenantId: 'a', ...params })).sort()).toEqual(
      expected
    )
  })

  // A tenant's answer counts its own members; a room holding only others answers as an empty one.
  it('answers one room to a tenant', () => {
    const { inspection } = service()
    expect(inspection.getRoom({ roomId: 'r-a', tenantId: 'a' }).members).toBe(1)
    expect(inspection.getRoom({ roomId: 'shared', tenantId: 'a' }).members).toBe(1)
    expect(inspection.getRoom({ roomId: 'r-a', tenantId: 'other' })).toStrictEqual(
      inspection.getRoom({ roomId: 'r-a', tenantId: 'nobody' })
    )
    expect(inspection.getRoom({ roomId: 'r-a', tenantId: 'other' }).members).toBe(0)
  })

  // The scope fails closed: a call that lost its tenant is refused, never answered for every tenant.
  it.each([undefined, null, '', '  '])('refuses a room read with a tenantId of %p', (tenantId) => {
    const { inspection } = service()
    expect(() => inspection.getRoom({ roomId: 'shared', tenantId: tenantId as string })).toThrow(
      expect.objectContaining({ code: 'REALTIME_ADMIN_INVALID_REQUEST' })
    )
    expect(() => inspection.getRoom({ roomId: 'shared' } as never)).toThrow(
      expect.objectContaining({ code: 'REALTIME_ADMIN_INVALID_REQUEST' })
    )
  })

  // The platform's read is a method of its own, and counts every tenant.
  it('answers one room to the platform', () => {
    const { inspection } = service()
    expect(inspection.getRoomPlatform({ roomId: 'shared' }).members).toBe(2)
    expect(() => inspection.getRoomPlatform({ roomId: '' })).toThrow(
      expect.objectContaining({ code: 'REALTIME_ADMIN_INVALID_REQUEST' })
    )
  })

  // Without a store the cluster view is this instance, and says so.
  it('answers the instance as the cluster when no store is configured', async () => {
    await expect(service().inspection.getClusterSummary()).resolves.toStrictEqual({
      scope: 'instance',
      isComplete: true,
      skipped: 0,
      instances: [
        {
          instanceId: 'self',
          connections: { total: 4, sse: 3, websocket: 1 },
          users: 2,
          rooms: 3,
          at: expect.any(Number),
          isSelf: true
        }
      ],
      connections: { total: 4, sse: 3, websocket: 1 },
      users: 2,
      roomsScope: 'instance'
    })
  })

  // Every instance's totals are added; users are not, because one user may be on two of them.
  it('adds up the instances of the cluster', async () => {
    const client = new FakeHash()
    client.fields.set('z', JSON.stringify(other('z')))
    client.fields.set('b', JSON.stringify(other('b')))
    client.fields.set('self', JSON.stringify(other('self')))
    const summary = await clustered(client).inspection.getClusterSummary()
    expect(summary.instances.map((instance) => [instance.instanceId, instance.isSelf])).toEqual([
      ['b', false],
      ['self', true],
      ['z', false]
    ])
    expect(summary).toMatchObject({
      scope: 'cluster',
      isComplete: true,
      skipped: 0,
      connections: { total: 8, sse: 5, websocket: 3 },
      users: null
    })
  })

  // A field that cannot be read makes the answer say it is partial.
  it('says when the cluster view is partial', async () => {
    const client = new FakeHash()
    client.fields.set('bad', 'x')
    await expect(clustered(client).inspection.getClusterSummary()).resolves.toMatchObject({
      isComplete: false,
      skipped: 1
    })
  })

  // A store that cannot be read is a 503 with nothing of the driver's text.
  it('rejects when the store cannot be read', async () => {
    const client = new FakeHash()
    jest.spyOn(client, 'hgetall').mockImplementation(() => {
      throw new Error('connect ECONNREFUSED redis.internal:6379')
    })
    const failure = await clustered(client)
      .inspection.getClusterSummary()
      .catch((error: unknown) => error)
    expectGenericServiceUnavailable(failure)
    expect(failure).toMatchObject({ code: 'REALTIME_ADMIN_STORE_UNAVAILABLE' })
    expect((failure as Error).message).not.toContain('redis.internal')
  })

  // The reply can be later than the question: a write made in between is not a date from the future.
  it('counts an instance that wrote while a slow read was on its way', async () => {
    let now = 1_000_000
    const client = new (class extends FakeHash {
      override hgetall(key: string): Record<string, string> {
        now += 5_000
        this.fields.set(
          'other',
          JSON.stringify({
            instanceId: 'other',
            connections: { total: 1, sse: 1, websocket: 0 },
            users: 1,
            rooms: 0,
            at: now - 500
          })
        )
        return super.hgetall(key)
      }
    })()
    const { inspection } = clustered(client)
    const clock = jest.spyOn(Date, 'now').mockImplementation(() => now)
    try {
      const summary = await inspection.getClusterSummary()
      expect(summary).toMatchObject({ isComplete: true, skipped: 0 })
      expect(summary.instances.map((instance) => instance.instanceId)).toContain('other')
    } finally {
      clock.mockRestore()
    }
  })

  // Removal is decided by the age when the read was asked for, not by how long the reply took.
  it('keeps a field that was fresh when a slow read was asked for', async () => {
    let now = 1_000_000
    const client = new (class extends FakeHash {
      override hgetall(key: string): Record<string, string> {
        const reply = super.hgetall(key)
        now += 5_000
        return reply
      }
    })()
    client.fields.set(
      'other',
      JSON.stringify({
        instanceId: 'other',
        connections: { total: 1, sse: 1, websocket: 0 },
        users: 1,
        rooms: 0,
        at: now - 500
      })
    )
    const { inspection } = clustered(client)
    const clock = jest.spyOn(Date, 'now').mockImplementation(() => now)
    try {
      await inspection.getClusterSummary()
      expect(client.fields.has('other')).toBe(true)
    } finally {
      clock.mockRestore()
    }
  })

  // The store gives up after the library's hook timeout.
  it('builds its store only when snapshots are configured', () => {
    const read = jest.spyOn(SnapshotStore.prototype, 'read')
    void service().inspection.getClusterSummary()
    expect(read).not.toHaveBeenCalled()
  })

  // A refusal names the parameter it refused.
  it.each([
    ['tenantId', () => service().inspection.getTenantSummary({ tenantId: '' })],
    ['tenantId', () => service().inspection.listConnections({ tenantId: '' })],
    ['userId', () => service().inspection.listConnections({ tenantId: 'a', userId: '' })],
    ['tenantId', () => service().inspection.listRooms({ tenantId: '' })],
    ['tenantId', () => service().inspection.getRoom({ tenantId: '', roomId: 'r-a' })]
  ])('names %s in its refusal (%#)', (field, attempt) => {
    expect(attempt).toThrow(`\`${field}\` must be a non-blank string`)
  })

  // A cursor a client holds stays valid on another instance and across a rolling deploy.
  it('issues the same cursor for the same page', () => {
    const { inspection } = service()
    expect({
      connections: inspection.listConnections({ tenantId: 'a', limit: 1 }).nextCursor,
      rooms: inspection.listRooms({ tenantId: 'a', limit: 1 }).nextCursor,
      platform: inspection.listRoomsPlatform({ limit: 1 }).nextCursor
    }).toStrictEqual({
      connections: 'WyJIeW0xdDdyQUhCSUMzOEZzRDA3SXJleHo1YmV1ellQMVFJSUNPWUFBc0N3IiwxMDAwLCJhMSJd',
      rooms: 'WyJ1cDNvRE03VXhlNVZMVGF4dGpwTkRPRk1MRmVSODRDYnh4T0lJTEdzZmZrIiwici1hIiwiIl0',
      platform: 'WyJLb3ZLRHhEYlVaWjFfZnBTcUhyX094YjB0Ym45czd1bDJ2S1lvaS1lOHlJIiwici1hIiwiIl0'
    })
  })

  // The store's failure is named by the service that read it.
  it('says that the snapshot store could not be read', async () => {
    const client = new FakeHash()
    jest.spyOn(client, 'hgetall').mockImplementation(() => {
      throw new Error('down')
    })
    await expect(clustered(client).inspection.getClusterSummary()).rejects.toThrow(
      '[RealtimeInspectionService] REALTIME_ADMIN_STORE_UNAVAILABLE: the snapshot store could not be read'
    )
  })
})
