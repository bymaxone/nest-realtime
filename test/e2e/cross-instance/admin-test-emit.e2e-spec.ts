/**
 * @fileoverview Two applications over one Redis channel: a test emit of one tenant sent from the first
 * reaches that tenant's connections on the second, and no other tenant's. Needs `REDIS_URL`.
 * @layer e2e
 */
import type { INestApplicationContext, MessageEvent } from '@nestjs/common'
import { Global, Module } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { Redis } from 'ioredis'
import { Subject } from 'rxjs'
import {
  BymaxRealtimeAdminModule,
  REALTIME_ADMIN_AUDIT,
  RealtimeTestEmitService
} from '../../../src/admin'
import type { AdminAuditEntry } from '../../../src/admin'
import { RedisRealtimePubSub, SseTransport } from '../../../src/internal'
import { BymaxRealtimeModule } from '../../../src/server'

const REDIS_URL = process.env['REDIS_URL']
if (!REDIS_URL) throw new Error('REDIS_URL is required for the admin test emit suite')

/** One application with its own bus and Redis client, and the records its audit sink was given. */
async function instance(channel: string) {
  const client = new Redis(REDIS_URL as string)
  const bus = new RedisRealtimePubSub({ client, channel })
  const entries: AdminAuditEntry[] = []
  const sink = { record: async (entry: AdminAuditEntry) => void entries.push(entry) }

  @Global()
  @Module({
    providers: [{ provide: REALTIME_ADMIN_AUDIT, useValue: sink }],
    exports: [REALTIME_ADMIN_AUDIT]
  })
  class AuditModule {}

  const app = await Test.createTestingModule({
    imports: [
      BymaxRealtimeModule.forRoot({
        transport: 'sse',
        authenticator: { authenticate: async () => null },
        pubsub: bus
      }),
      AuditModule,
      BymaxRealtimeAdminModule.forRoot()
    ]
  }).compile()
  await app.init()
  return { app, client, entries }
}

/** A connection held by `app`, and the events written to it. */
async function connect(
  app: INestApplicationContext,
  connectionId: string,
  userId: string,
  tenantId: string
): Promise<MessageEvent[]> {
  const received: MessageEvent[] = []
  const subject = new Subject<MessageEvent>()
  subject.subscribe((event) => received.push(event))
  await app.get(SseTransport, { strict: false }).registerConnection({
    connectionId,
    auth: { userId, tenantId },
    subject,
    close$: new Subject<void>(),
    ip: '127.0.0.1',
    userAgent: undefined
  })
  return received
}

/** The names of the events received that the test emitted. */
const emitted = (received: MessageEvent[]): string[] =>
  received.map((event) => event.type ?? '').filter((type) => type.startsWith('check.'))

describe('A test emit across two instances', () => {
  const apps: Array<Awaited<ReturnType<typeof instance>>> = []

  afterEach(async () => {
    for (const { app, client } of apps.splice(0)) {
      await app.close()
      client.disconnect()
    }
  })

  /** Two instances on one channel, with the same user id under two tenants on the second. */
  async function cluster() {
    const channel = `bymax:test:${process.pid}:${Date.now()}`
    const a = await instance(channel)
    const b = await instance(channel)
    apps.push(a, b)
    const underA = await connect(b.app, 'b-a', 'u1', 'tenant-a')
    const underB = await connect(b.app, 'b-b', 'u1', 'tenant-b')
    return { a, underA, underB }
  }

  /** Resolve once `received` holds `event`: the publish is asynchronous. */
  async function arrival(received: MessageEvent[], event: string): Promise<void> {
    const deadline = Date.now() + 5_000
    while (!emitted(received).includes(event)) {
      if (Date.now() > deadline) throw new Error(`${event} did not arrive`)
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
  }

  // Scenario: an emit of tenant A aimed at a user id that tenant B also has, sent where neither is connected.
  // Expected: only tenant A's connection receives it. The later emit to tenant B shows that its connection was
  // listening, and by the channel's order anything sent to it before would be there.
  it('reaches the user under the emitting tenant only', async () => {
    const { a, underA, underB } = await cluster()
    const service = a.app.get(RealtimeTestEmitService)
    const actor = { id: 'admin-1' }

    const result = await service.emit({
      tenantId: 'tenant-a',
      actor,
      target: { kind: 'user', userId: 'u1' },
      event: 'check.user',
      payload: {}
    })
    await service.emit({
      tenantId: 'tenant-b',
      actor,
      target: { kind: 'tenant' },
      event: 'check.after',
      payload: {}
    })
    await arrival(underB, 'check.after')

    expect(result).toMatchObject({ localConnections: 0, isPublishedToCluster: true })
    expect(emitted(underA)).toEqual(['check.user'])
    expect(emitted(underB)).toEqual(['check.after'])
    expect(a.entries.map((entry) => entry.outcome)).toEqual([
      'requested',
      'succeeded',
      'requested',
      'succeeded'
    ])
  })
})
