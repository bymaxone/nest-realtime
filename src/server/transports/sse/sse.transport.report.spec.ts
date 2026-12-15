/**
 * @fileoverview The SSE transport's reporting emit: who receives it, what reaches the bus, and what it answers.
 * @layer transport
 */
import { Logger } from '@nestjs/common'
import { addConn, build } from '../../../../test/fixtures/sse/transport-harness'
import { RealtimeMetricsTally } from '../../observability/realtime-metrics-tally'
import { InMemoryPubSub } from '../../pubsub/in-memory-pubsub'
import type { EmitAim } from '../reporting-transport.interface'

describe('SseTransport.emitReporting', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  // Scenario: one user id under two tenants and under none, then an emit for the pair. Expected: only the
  // connections of that tenant receive it. Why: a tenant-scoped test emit must not cross tenants.
  it('delivers a tenant-user emit to that pair only, and counts it once', async () => {
    const tally = new RealtimeMetricsTally()
    const { transport, connections } = build({ tally })
    const mine = addConn(connections, { connectionId: 'a', userId: 'u1', tenantId: 't1' })
    const theirs = addConn(connections, { connectionId: 'b', userId: 'u1', tenantId: 't2' })
    const none = addConn(connections, { connectionId: 'c', userId: 'u1' })

    await transport.emitReporting({ kind: 'tenant-user', tenantId: 't1', userId: 'u1' }, 'e', 1)

    expect(mine.received).toHaveLength(1)
    expect(theirs.received).toHaveLength(0)
    expect(none.received).toHaveLength(0)
    expect(tally.snapshot().emitted).toEqual({ sse: 1, websocket: 0 })
  })

  // Scenario: an emit for a pair with no connection here, with an offline queue wired. Expected: nothing is
  // appended or kept for replay. Why: both are kept by user, so another tenant's connection would read them.
  it('keeps a tenant-user emit out of the offline queue and the replay buffer', async () => {
    const offlineQueue = { append: jest.fn(), since: jest.fn() }
    const { transport, replay } = build({ offlineQueue: offlineQueue as never })
    const kept = jest.spyOn(replay, 'append')

    await transport.emitReporting({ kind: 'tenant-user', tenantId: 't1', userId: 'u1' }, 'e', 1)

    expect(offlineQueue.append).not.toHaveBeenCalled()
    expect(kept).not.toHaveBeenCalled()
  })

  // Scenario: each kind of aim over a distributed bus. Expected: the message the other instances need, and `true`.
  it.each<[EmitAim, string, object]>([
    [{ kind: 'user', userId: 'u1' }, 'emitToUser', { userId: 'u1' }],
    [
      { kind: 'tenant-user', tenantId: 't1', userId: 'u1' },
      'emitToTenantUser',
      { tenantId: 't1', userId: 'u1' }
    ],
    [{ kind: 'tenant', tenantId: 't1' }, 'emitToTenant', { tenantId: 't1' }],
    [{ kind: 'room', roomId: 'lobby' }, 'emitToRoom', { roomId: 'lobby' }],
    [{ kind: 'all' }, 'broadcast', {}]
  ])('publishes %j as %s and answers true', async (aim, op, args) => {
    const { transport, publish } = build()

    await expect(transport.emitReporting(aim, 'e', 1)).resolves.toBe(true)

    expect(publish).toHaveBeenCalledWith(
      expect.objectContaining({ op, args: expect.objectContaining({ ...args, event: 'e' }) })
    )
  })

  // Scenario: the bus refuses the publish. Expected: the call resolves with `false`, for a user and for a tenant.
  it.each<EmitAim>([
    { kind: 'user', userId: 'u1' },
    { kind: 'tenant', tenantId: 't1' }
  ])('answers false when the bus refuses %j', async (aim) => {
    const { transport, publish } = build()
    publish.mockRejectedValue(new Error('down'))

    await expect(transport.emitReporting(aim, 'e', 1)).resolves.toBe(false)
  })

  // Scenario: the in-memory bus, which reaches no other instance. Expected: `false`, although it took the publish.
  it.each<EmitAim>([{ kind: 'user', userId: 'u1' }, { kind: 'all' }])(
    'answers false over the in-memory bus for %j',
    async (aim) => {
      const { transport } = build()
      Object.assign(transport, { pubsub: new InMemoryPubSub() })

      await expect(transport.emitReporting(aim, 'e', 1)).resolves.toBe(false)
    }
  )

  // Scenario: a room name the library refuses. Expected: the call rejects and nothing is published.
  it('refuses a room name that emitToRoom would refuse', async () => {
    const { transport, publish } = build()

    await expect(transport.emitReporting({ kind: 'room', roomId: '' }, 'e', 1)).rejects.toThrow()

    expect(publish).not.toHaveBeenCalled()
  })

  // Scenario: an aim whose tenant or user holds an unpaired surrogate, and a revocation of such a user.
  // Expected: refused with REALTIME_AUTH_FAILED before anything is delivered or published, so a call
  // that does not come through `RealtimeService` is held to the same rule.
  it.each([
    [{ kind: 'user', userId: 'u-\uD800' }],
    [{ kind: 'tenant', tenantId: 't-\uDC00' }],
    [{ kind: 'tenant-user', tenantId: 't-\uD800', userId: 'u1' }],
    [{ kind: 'tenant-user', tenantId: 't1', userId: 'u-\uD800' }]
  ] as [EmitAim][])('refuses the ill-formed aim %j and delivers nothing', async (aim) => {
    const { transport, connections, publish } = build()
    const held = addConn(connections, { connectionId: 'a', userId: 'u1', tenantId: 't1' })

    await expect(transport.emitReporting(aim, 'e', 1)).rejects.toMatchObject({
      code: 'REALTIME_AUTH_FAILED'
    })

    expect(held.received).toHaveLength(0)
    expect(publish).not.toHaveBeenCalled()
  })

  it('refuses to revoke a user whose id is ill-formed, before the bus is asked', async () => {
    const { transport, publish } = build()

    await expect(transport.disconnectUser('u-\uD800')).rejects.toMatchObject({
      code: 'REALTIME_AUTH_FAILED',
      message: expect.stringContaining('disconnectUser: `userId` must be well-formed UTF-16')
    })
    expect(publish).not.toHaveBeenCalled()
  })
})
