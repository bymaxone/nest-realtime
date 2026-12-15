/**
 * @fileoverview Connection records and registries for the admin specs.
 * @layer test
 */
import {
  ConnectionRegistry,
  InMemoryPubSub,
  RoomRegistry,
  type ConnectionRecord,
  type RealtimeService
} from '@bymax-one/nest-realtime/internal'
import { RealtimeReads } from '../../../src/admin/admin-reads'

/** What a spec says about one connection. */
export type RecordSeed = Partial<ConnectionRecord> & {
  connectionId: string
  userId: string
  rooms?: readonly string[]
}

/** A record with the fields a spec does not care about filled in. */
export function record(seed: RecordSeed): ConnectionRecord {
  return {
    connectionId: seed.connectionId,
    userId: seed.userId,
    tenantId: seed.tenantId,
    transport: seed.transport ?? 'sse',
    ip: seed.ip ?? '203.0.113.9',
    userAgent: seed.userAgent,
    connectedAt: seed.connectedAt ?? new Date(1_000),
    subject: null,
    close$: null,
    originalAuth: {
      userId: seed.userId,
      tenantId: seed.tenantId,
      roles: ['secret-role'],
      metadata: { token: 'secret-token' }
    }
  }
}

/** The two registries with these connections in them, each joined to its rooms as a transport does it. */
export function registries(seeds: readonly RecordSeed[]) {
  const connections = new ConnectionRegistry()
  const rooms = new RoomRegistry()
  for (const seed of seeds) {
    connections.register(record(seed))
    const own = [`user:${seed.userId}`]
    if (seed.tenantId !== undefined) own.push(`tenant:${seed.tenantId}`)
    for (const room of [...own, ...(seed.rooms ?? [])]) rooms.join(seed.connectionId, room)
  }
  const service = { isPubSubReady: () => true } as RealtimeService
  const reads = new RealtimeReads(connections, rooms, service, new InMemoryPubSub())
  return { connections, rooms, reads }
}

/** A hash in memory with the three calls the snapshot store makes. */
export class FakeHash {
  readonly fields = new Map<string, string>()
  readonly calls: string[] = []

  hset(_key: string, field: string, value: string): number {
    this.calls.push('hset')
    this.fields.set(field, value)
    return 1
  }

  hgetall(_key: string): Record<string, string> {
    this.calls.push('hgetall')
    return Object.fromEntries(this.fields)
  }

  hdel(_key: string, ...fields: string[]): number {
    this.calls.push('hdel')
    for (const field of fields) this.fields.delete(field)
    return fields.length
  }
}
