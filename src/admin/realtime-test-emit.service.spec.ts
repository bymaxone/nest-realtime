/**
 * @fileoverview Unit tests for the audited test emit: the order of its checks, what it counts, what
 * it records and what it sends.
 * @layer services
 */
import { Logger } from '@nestjs/common'
import type {
  BymaxRealtimeModuleOptions,
  IReportingTransport
} from '@bymax-one/nest-realtime/internal'
import { registries } from '../../test/fixtures/admin/admin-records'
import type { AdminAuditEntry, PlatformEmitTarget, TenantEmitTarget } from './admin.interface'
import { RealtimeTestEmitService } from './realtime-test-emit.service'
import { TestEmitSender } from './test-emit-sender'

/** A payload no audit record or log line may hold. */
const MARKER = 'payload-marker-4f2a'

const actor = { id: 'admin-1' }

const SEEDS = [
  { connectionId: 'a1', userId: 'u1', tenantId: 'a', rooms: ['lobby'] },
  { connectionId: 'a2', userId: 'u1', tenantId: 'a' },
  { connectionId: 'a3', userId: 'u2', tenantId: 'a' },
  { connectionId: 'b1', userId: 'u1', tenantId: 'b', rooms: ['lobby'] },
  { connectionId: 'b2', userId: 'u3', tenantId: 'b' }
]

interface Setup {
  readonly isBroadcastAllowed?: boolean
  readonly sink?: object | undefined
  readonly hookTimeoutMs?: number
}

/** The service over fake transport and sink, with the calls each received in order. */
function setup(given: Setup = {}) {
  const calls: string[] = []
  const entries: AdminAuditEntry[] = []
  const transport = {
    emitReporting: jest.fn<Promise<boolean>, Parameters<IReportingTransport['emitReporting']>>(
      async () => {
        calls.push('send')
        return true
      }
    )
  }
  const sink = {
    record: jest.fn((entry: AdminAuditEntry): void | Promise<void> => {
      calls.push(entry.outcome)
      entries.push(entry)
    })
  }
  const sender = new TestEmitSender(
    transport,
    { hookTimeoutMs: given.hookTimeoutMs } as BymaxRealtimeModuleOptions,
    'sink' in given ? given.sink : sink
  )
  const held = registries(SEEDS)
  const service = new RealtimeTestEmitService(held.reads, sender, {
    snapshots: undefined,
    testEmit: { isBroadcastAllowed: given.isBroadcastAllowed ?? false, maxPayloadBytes: 64 }
  })
  return { service, transport, sink, calls, entries, ...held }
}

/** A tenant call with the parts a spec does not care about filled in. */
const scoped = (target: TenantEmitTarget, payload: unknown = { m: MARKER }) => ({
  tenantId: 'a',
  actor,
  target,
  event: 'demo',
  payload
})

/** A platform call with the parts a spec does not care about filled in. */
const platform = (target: PlatformEmitTarget, payload: unknown = 1) => ({
  actor,
  target,
  event: 'demo',
  payload
})

let logged: jest.SpyInstance

beforeEach(() => {
  logged = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
})

afterEach(() => jest.restoreAllMocks())

describe('RealtimeTestEmitService', () => {
  // `requested` is written before anything is sent, and the outcome after.
  it('records, sends and records again', async () => {
    const { service, transport, calls, entries } = setup()
    const result = await service.emit(scoped({ kind: 'user', userId: 'u1' }))
    expect(calls).toEqual(['requested', 'send', 'succeeded'])
    expect(transport.emitReporting).toHaveBeenCalledWith(
      { kind: 'tenant-user', tenantId: 'a', userId: 'u1' },
      'demo',
      { m: MARKER }
    )
    expect(result).toStrictEqual({
      scope: 'instance',
      localConnections: 2,
      isPublishedToCluster: true,
      payloadBytes: JSON.stringify({ m: MARKER }).length,
      at: new Date(result.at).toISOString()
    })
    const recorded = {
      action: 'realtime.test.emit',
      actor,
      target: { kind: 'user', id: 'u1' },
      outcome: 'requested',
      at: expect.any(String),
      details: { event: 'demo', payloadBytes: result.payloadBytes, tenantId: 'a' }
    }
    expect(entries).toStrictEqual([
      recorded,
      { ...recorded, outcome: 'succeeded', details: { ...recorded.details, localConnections: 2 } }
    ])
    expect(Date.parse(entries[0]!.at)).not.toBeNaN()
    expect(JSON.stringify([entries, logged.mock.calls])).not.toContain(MARKER)
  })

  // The count is of what the aim covers on this instance, per kind of target.
  it.each([
    [{ kind: 'user', userId: 'u1' } as const, 3],
    [{ kind: 'tenant', tenantId: 'b' } as const, 2],
    [{ kind: 'room', roomId: 'lobby' } as const, 2],
    [{ kind: 'room', roomId: 'nobody' } as const, 0],
    [{ kind: 'all', isConfirmed: true } as const, 5]
  ])('counts the connections of %p', async (target, count) => {
    const { service } = setup({ isBroadcastAllowed: true })
    await expect(service.emitPlatform(platform(target))).resolves.toMatchObject({
      localConnections: count
    })
  })

  // A platform call aimed at one user, tenant or room is not a broadcast: it needs no
  // `isBroadcastAllowed`, which only the target `all` asks for. The gate must look at the kind.
  it.each([
    [{ kind: 'user', userId: 'u1' } as const],
    [{ kind: 'tenant', tenantId: 'b' } as const],
    [{ kind: 'room', roomId: 'lobby' } as const]
  ])('sends a platform %p while broadcasts are not allowed', async (target) => {
    const { service, transport } = setup({ isBroadcastAllowed: false })
    await expect(service.emitPlatform(platform(target))).resolves.toMatchObject({
      localConnections: expect.any(Number)
    })
    expect(transport.emitReporting).toHaveBeenCalledTimes(1)
  })

  // The same gate shut and open for the target `all`: refused with a 409 before anything is sent,
  // then sent once it is allowed.
  it('refuses a platform broadcast until it is allowed', async () => {
    const shut = setup({ isBroadcastAllowed: false })
    await expect(
      shut.service.emitPlatform(platform({ kind: 'all', isConfirmed: true }))
    ).rejects.toMatchObject({ code: 'REALTIME_ADMIN_NOT_CONFIGURED', status: 409 })
    expect(shut.transport.emitReporting).not.toHaveBeenCalled()

    const open = setup({ isBroadcastAllowed: true })
    await open.service.emitPlatform(platform({ kind: 'all', isConfirmed: true }))
    expect(open.transport.emitReporting).toHaveBeenCalledTimes(1)
  })

  // A tenant call with no tenant id names that field in its refusal, not another one.
  it('names the tenant id when a tenant call lacks it', async () => {
    const { service } = setup()
    await expect(
      service.emit({ ...scoped({ kind: 'tenant' }), ...JSON.parse('{"tenantId":7}') })
    ).rejects.toMatchObject({
      code: 'REALTIME_ADMIN_INVALID_REQUEST',
      response: expect.objectContaining({ details: { field: 'tenantId' } })
    })
  })

  // The lost record is logged by the admin module's logger, with its own words.
  it('logs a lost record under the admin module with a plain message', async () => {
    const { service, sink } = setup()
    sink.record.mockImplementation(() => {
      throw new Error('sink down')
    })
    await expect(service.emit(scoped({ kind: 'tenant' }))).rejects.toThrow()
    expect(logged).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'An audit record of a test emit could not be written' })
    )
    expect(Reflect.get(logged.mock.instances[0] as object, 'context')).toBe(
      'BymaxRealtimeAdminModule'
    )
  })

  // A tenant-scoped tenant emit counts that tenant only.
  it('counts one tenant for a tenant target of a scoped call', async () => {
    const { service } = setup()
    await expect(service.emit(scoped({ kind: 'tenant' }))).resolves.toMatchObject({
      localConnections: 3
    })
  })

  // A user of another tenant and a user who is nowhere answer alike: no oracle across tenants.
  it('answers a user of another tenant as it answers nobody', async () => {
    const { service, entries } = setup()
    const elsewhere = await service.emit(scoped({ kind: 'user', userId: 'u3' }))
    const nowhere = await service.emit(scoped({ kind: 'user', userId: 'ghost' }))
    expect({ ...elsewhere, at: '' }).toStrictEqual({ ...nowhere, at: '' })
    expect(elsewhere.localConnections).toBe(0)
    expect(entries.map((entry) => entry.outcome)).toEqual([
      'requested',
      'succeeded',
      'requested',
      'succeeded'
    ])
  })

  // The count is taken after `requested` was written, so it is of the moment of the send.
  it('counts after the requested record', async () => {
    const { service, sink, connections } = setup()
    sink.record.mockImplementation((entry) => {
      if (entry.outcome === 'requested') connections.unregister('a3')
    })
    await expect(service.emit(scoped({ kind: 'tenant' }))).resolves.toMatchObject({
      localConnections: 2
    })
  })

  // Without somewhere to record, nothing is checked, recorded or sent.
  it.each([undefined, {}, { record: 'no' }])('refuses with the sink %p', async (sink) => {
    const { service, transport } = setup({ sink })
    await expect(service.emit(undefined as never)).rejects.toMatchObject({
      code: 'REALTIME_ADMIN_AUDIT_UNAVAILABLE',
      status: 503
    })
    expect(transport.emitReporting).not.toHaveBeenCalled()
  })

  // A broadcast that is not allowed is refused before the audit, whatever else is wrong.
  it('refuses a broadcast that is not allowed with nothing recorded', async () => {
    const { service, calls } = setup()
    await expect(service.emitPlatform({ target: { kind: 'all' } } as never)).rejects.toMatchObject({
      code: 'REALTIME_ADMIN_NOT_CONFIGURED',
      status: 409
    })
    expect(calls).toEqual([])
  })

  // A scoped call has no broadcast, so its `all` target is a bad target and is recorded.
  it('records an `all` target of a scoped call as a failure', async () => {
    const { service, entries } = setup()
    await expect(service.emit(scoped({ kind: 'all' } as never))).rejects.toMatchObject({
      code: 'REALTIME_ADMIN_INVALID_REQUEST'
    })
    expect(entries).toMatchObject([{ outcome: 'failed', target: null }])
  })

  // With no usable actor or event name there is no record to write.
  it.each([
    [{ actor: undefined }, 'actor'],
    [{ event: 'disconnect' }, 'event']
  ])('refuses %p with nothing recorded', async (override, field) => {
    const { service, calls } = setup()
    const params = { ...scoped({ kind: 'tenant' }), ...override } as never
    await expect(service.emit(params)).rejects.toMatchObject({
      response: { details: { field } }
    })
    expect(calls).toEqual([])
  })

  // Every other refusal writes exactly one `failed` record, with what had been accepted by then.
  it.each([
    [{ tenantId: ' ' }, null, {}, 'REALTIME_ADMIN_INVALID_REQUEST'],
    [{ target: 7 }, null, { tenantId: 'a' }, 'REALTIME_ADMIN_INVALID_REQUEST'],
    [
      { payload: 1n },
      { kind: 'tenant', id: 'a' },
      { tenantId: 'a' },
      'REALTIME_ADMIN_INVALID_REQUEST'
    ],
    [
      { payload: MARKER.repeat(8) },
      { kind: 'tenant', id: 'a' },
      { tenantId: 'a', payloadBytes: MARKER.length * 8 + 2 },
      'REALTIME_ADMIN_LIMIT_EXCEEDED'
    ]
  ])('records the refusal of %p', async (override, target, details, code) => {
    const { service, entries, transport } = setup()
    const params = { ...scoped({ kind: 'tenant' }), ...override } as never
    await expect(service.emit(params)).rejects.toMatchObject({ code })
    expect(entries).toStrictEqual([
      {
        action: 'realtime.test.emit',
        actor,
        target,
        outcome: 'failed',
        at: expect.any(String),
        details: { event: 'demo', payloadBytes: null, code, ...details }
      }
    ])
    expect(JSON.stringify(entries)).not.toContain(MARKER)
    expect(transport.emitReporting).not.toHaveBeenCalled()
  })

  // The transport's own failure is rethrown unchanged; only a library code reaches the audit.
  it.each([
    [Object.assign(new Error('boom'), { code: 'REALTIME_AUTH_FAILED' }), 'REALTIME_AUTH_FAILED'],
    [Object.assign(new Error('boom'), { code: 'ECONNREFUSED' }), undefined],
    ['boom', undefined],
    [null, undefined]
  ])('records and rethrows a send that fails with %p', async (failure, code) => {
    const { service, transport, entries } = setup()
    transport.emitReporting.mockRejectedValue(failure)
    await expect(service.emit(scoped({ kind: 'tenant' }))).rejects.toBe(failure)
    expect(entries.map((entry) => entry.outcome)).toEqual(['requested', 'failed'])
    expect(entries[1]!.details.code).toBe(code)
    expect('code' in entries[1]!.details).toBe(code !== undefined)
    expect(entries[1]!.details.localConnections).toBe(3)
  })

  // Fail closed: a `requested` record that cannot be written stops the send.
  it.each([
    [
      () => {
        throw new Error('sink down')
      }
    ],
    [() => Promise.reject(new Error('sink down'))]
  ])('sends nothing when the requested record fails (%#)', async (record) => {
    const { service, sink, transport } = setup()
    sink.record.mockImplementation(record)
    await expect(service.emit(scoped({ kind: 'tenant' }))).rejects.toMatchObject({
      code: 'REALTIME_ADMIN_AUDIT_FAILED',
      status: 503,
      cause: expect.objectContaining({ message: 'sink down' })
    })
    expect(transport.emitReporting).not.toHaveBeenCalled()
    expect(logged).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'REALTIME_ADMIN_AUDIT_WRITE_FAILED',
        outcome: 'requested'
      })
    )
    expect(sink.record).toHaveBeenCalledTimes(1)
  })

  // A sink that never answers is given up on after `hookTimeoutMs`.
  it('sends nothing when the sink does not answer in time', async () => {
    const { service, sink, transport } = setup({ hookTimeoutMs: 20 })
    sink.record.mockImplementation(() => new Promise<void>(() => {}))
    await expect(service.emit(scoped({ kind: 'tenant' }))).rejects.toMatchObject({
      code: 'REALTIME_ADMIN_AUDIT_FAILED'
    })
    expect(transport.emitReporting).not.toHaveBeenCalled()
  })

  // What already happened is answered as it happened; the lost record is logged.
  it('answers the send when the succeeded record fails', async () => {
    const { service, sink } = setup()
    sink.record.mockImplementation((entry) => {
      if (entry.outcome === 'succeeded') throw new Error('sink down')
    })
    await expect(service.emit(scoped({ kind: 'tenant' }))).resolves.toMatchObject({
      localConnections: 3
    })
    expect(logged).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: 'succeeded', err: expect.any(Error) })
    )
  })

  // A sink that changes a record changes neither the next one nor what is sent.
  it('gives the sink copies of its own', async () => {
    const { service, sink, entries, transport } = setup()
    sink.record.mockImplementation((entry) => {
      entries.push(structuredClone(entry))
      Object.assign(entry.actor, { id: 'changed' })
      Object.assign(entry.target!, { id: 'changed' })
    })
    await service.emit(scoped({ kind: 'user', userId: 'u1' }))
    expect(entries[1]).toMatchObject({ actor, target: { id: 'u1' } })
    expect(transport.emitReporting.mock.calls[0]![0]).toMatchObject({ userId: 'u1' })
  })

  // The sink is called as a method of itself, as a class instance needs.
  it('calls the sink on itself', async () => {
    class Sink {
      readonly outcomes: string[] = []
      record(entry: AdminAuditEntry): void {
        this.outcomes.push(entry.outcome)
      }
    }
    const sink = new Sink()
    const { service } = setup({ sink })
    await service.emit(scoped({ kind: 'tenant' }))
    expect(sink.outcomes).toEqual(['requested', 'succeeded'])
  })

  // Parameters that are no object are refused before anything is read from them.
  it('refuses parameters that are not an object', async () => {
    const { service, calls } = setup()
    await expect(service.emit(7 as never)).rejects.toMatchObject({
      response: { details: { field: 'params' } }
    })
    expect(calls).toEqual([])
  })
})
