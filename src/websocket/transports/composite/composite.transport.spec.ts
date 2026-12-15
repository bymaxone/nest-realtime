/**
 * @fileoverview Unit tests for CompositeTransport fan-out and failure tolerance.
 * @layer transport
 */
import 'reflect-metadata'
import { Logger } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import type { TestingModule } from '@nestjs/testing'
import { SseTransport } from '@bymax-one/nest-realtime/internal'
import { expectGenericServiceUnavailable } from '../../../../test/fixtures/service-unavailable'
import { WebSocketTransport } from '../websocket/websocket.transport'
import { CompositeTransport } from './composite.transport'

/** Build a minimal mock of the methods we need from a transport. */
function makeTransportMock() {
  return {
    kind: 'sse' as const,
    emitToUser: jest.fn().mockResolvedValue(undefined),
    emitToTenant: jest.fn().mockResolvedValue(undefined),
    emitToRoom: jest.fn().mockResolvedValue(undefined),
    broadcast: jest.fn().mockResolvedValue(undefined),
    emitReporting: jest.fn().mockResolvedValue(true),
    joinRoom: jest.fn().mockResolvedValue(undefined),
    leaveRoom: jest.fn().mockResolvedValue(undefined),
    disconnect: jest.fn().mockResolvedValue(undefined)
  }
}

describe('CompositeTransport', () => {
  let composite: CompositeTransport
  let sseMock: ReturnType<typeof makeTransportMock>
  let wsMock: ReturnType<typeof makeTransportMock>
  let warnSpy: jest.SpyInstance

  beforeEach(async () => {
    sseMock = makeTransportMock()
    wsMock = makeTransportMock()
    warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CompositeTransport,
        { provide: SseTransport, useValue: sseMock },
        { provide: WebSocketTransport, useValue: wsMock }
      ]
    }).compile()

    composite = module.get(CompositeTransport)
  })

  afterEach(() => {
    warnSpy.mockRestore()
  })

  it('kind is sse (dominant transport — not both)', () => {
    // CompositeTransport always reports the dominant transport as sse (spec §6.3).
    expect(composite.kind).toBe('sse')
  })

  it('emitToUser calls both sse and ws with identical args', async () => {
    // Both transports must be called on every emit.
    await composite.emitToUser('u-1', 'evt', { v: 1 })
    expect(sseMock.emitToUser).toHaveBeenCalledWith('u-1', 'evt', { v: 1 })
    expect(wsMock.emitToUser).toHaveBeenCalledWith('u-1', 'evt', { v: 1 })
  })

  it('emitToTenant calls both transports with identical args', async () => {
    // Both transports get the same tenantId, event, data.
    await composite.emitToTenant('t-1', 'my-event', [1, 2])
    expect(sseMock.emitToTenant).toHaveBeenCalledWith('t-1', 'my-event', [1, 2])
    expect(wsMock.emitToTenant).toHaveBeenCalledWith('t-1', 'my-event', [1, 2])
  })

  it('emitToRoom calls both transports with identical args', async () => {
    // Both transports get the same roomId, event, data.
    await composite.emitToRoom('room:r', 'upd', null)
    expect(sseMock.emitToRoom).toHaveBeenCalledWith('room:r', 'upd', null)
    expect(wsMock.emitToRoom).toHaveBeenCalledWith('room:r', 'upd', null)
  })

  it('broadcast calls both transports with identical args', async () => {
    // broadcast fans out to both.
    await composite.broadcast('ping', { ts: 1 })
    expect(sseMock.broadcast).toHaveBeenCalledWith('ping', { ts: 1 })
    expect(wsMock.broadcast).toHaveBeenCalledWith('ping', { ts: 1 })
  })

  it('SSE emit rejection does not abort WS emit', async () => {
    // allSettled means a failure in SSE still allows WS to proceed.
    sseMock.emitToUser.mockRejectedValue(new Error('SSE down'))
    await composite.emitToUser('u-1', 'evt', {})
    expect(wsMock.emitToUser).toHaveBeenCalled()
    expect(warnSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        err: expect.objectContaining({ message: expect.stringContaining('SSE down') })
      })
    )
  })

  it('WS emit rejection does not abort SSE emit', async () => {
    // allSettled means a failure in WS still allows SSE to proceed.
    wsMock.emitToUser.mockRejectedValue(new Error('WS down'))
    await composite.emitToUser('u-1', 'evt', {})
    expect(sseMock.emitToUser).toHaveBeenCalled()
    expect(warnSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        err: expect.objectContaining({ message: expect.stringContaining('WS down') })
      })
    )
  })

  it('joinRoom and leaveRoom reach both transports', async () => {
    // Each transport decides whether it holds the connection; the composite asks both.
    await composite.joinRoom('conn-1', 'room:x')
    await composite.leaveRoom('conn-1', 'room:x')
    expect(sseMock.joinRoom).toHaveBeenCalledWith('conn-1', 'room:x')
    expect(wsMock.joinRoom).toHaveBeenCalledWith('conn-1', 'room:x')
    expect(sseMock.leaveRoom).toHaveBeenCalledWith('conn-1', 'room:x')
    expect(wsMock.leaveRoom).toHaveBeenCalledWith('conn-1', 'room:x')
  })

  it('joinRoom rejects with the failure of the transport that failed', async () => {
    // A failing owner must reach the caller: a client left out of a room it was added to
    // would otherwise be reported as joined.
    const failure = new Error('ws join failed')
    wsMock.joinRoom.mockRejectedValue(failure)
    await expect(composite.joinRoom('conn-1', 'room:x')).rejects.toBe(failure)
    expect(sseMock.joinRoom).toHaveBeenCalledWith('conn-1', 'room:x')
  })

  it('leaveRoom rejects with the failure of the transport that failed', async () => {
    // A client that stays in a room it was removed from keeps receiving that room's events.
    const failure = new Error('ws leave failed')
    wsMock.leaveRoom.mockRejectedValue(failure)
    await expect(composite.leaveRoom('conn-1', 'room:x')).rejects.toBe(failure)
    expect(sseMock.leaveRoom).toHaveBeenCalledWith('conn-1', 'room:x')
  })

  it('disconnect asks both transports and resolves when neither fails', async () => {
    // The transport that holds the connection closes it; the other is a no-op.
    await expect(composite.disconnect('conn-1', 'revoked')).resolves.toBeUndefined()
    expect(sseMock.disconnect).toHaveBeenCalledWith('conn-1', 'revoked')
    expect(wsMock.disconnect).toHaveBeenCalledWith('conn-1', 'revoked')
  })

  it('disconnect rejects with the failure of the transport that failed', async () => {
    // A revocation that did not reach the connection is not a success.
    const failure = new Error('sse fail')
    sseMock.disconnect.mockRejectedValue(failure)
    await expect(composite.disconnect('conn-1')).rejects.toBe(failure)
    expect(wsMock.disconnect).toHaveBeenCalledWith('conn-1', undefined)
  })

  // Both transports failing is reported once, under the code, naming the operation and the
  // connection and carrying every reason.
  it.each(['joinRoom', 'leaveRoom', 'disconnect'] as const)(
    '%s names both failures when both transports fail',
    async (op) => {
      sseMock[op].mockRejectedValue(new Error('sse fail'))
      wsMock[op].mockRejectedValue(new Error('ws fail'))
      const failure = await (
        op === 'disconnect' ? composite.disconnect('conn-1') : composite[op]('conn-1', 'room:x')
      ).catch((error: unknown) => error)
      expectGenericServiceUnavailable(failure)
      expect((failure as Error).message).toBe(
        `[CompositeTransport] REALTIME_TRANSPORT_UNAVAILABLE: ${op} of conn-1 failed on both transports`
      )
      expect((failure as { code?: unknown }).code).toBe('REALTIME_TRANSPORT_UNAVAILABLE')
      // The cause reads as both reasons, in the order the transports ran, which is what an operator
      // sees when the error is logged.
      expect(((failure as Error).cause as AggregateError).message).toBe('sse fail; ws fail')
      expect(((failure as Error).cause as AggregateError).errors.map(String)).toEqual([
        'Error: sse fail',
        'Error: ws fail'
      ])
    }
  )

  // An emit goes to the connections each transport holds, so one transport failing is logged and
  // resolved, and both failing rejects under the code with both reasons.
  describe.each([
    ['emitToUser', (c: CompositeTransport) => c.emitToUser('u-1', 'evt', {})],
    ['emitToTenant', (c: CompositeTransport) => c.emitToTenant('t-1', 'evt', {})],
    ['emitToRoom', (c: CompositeTransport) => c.emitToRoom('room:x', 'evt', {})],
    ['broadcast', (c: CompositeTransport) => c.broadcast('evt', {})]
  ] as const)('%s', (op, call) => {
    it('resolves, logging nothing, when both transports succeed', async () => {
      await expect(call(composite)).resolves.toBeUndefined()

      expect(warnSpy).not.toHaveBeenCalled()
      expect(sseMock[op]).toHaveBeenCalledTimes(1)
      expect(wsMock[op]).toHaveBeenCalledTimes(1)
    })

    it.each([
      ['sse', 'sse fail'],
      ['ws', 'ws fail']
    ] as const)('resolves and logs once when only %s fails', async (which, reason) => {
      ;(which === 'sse' ? sseMock : wsMock)[op].mockRejectedValue(new Error(reason))

      await expect(call(composite)).resolves.toBeUndefined()

      expect(warnSpy).toHaveBeenCalledTimes(1)
      expect(warnSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'REALTIME_COMPOSITE_PARTIAL_FAILURE',
          op,
          message: `Composite ${op} partially failed`,
          err: expect.objectContaining({ message: reason })
        })
      )
      expect(sseMock[op]).toHaveBeenCalledTimes(1)
      expect(wsMock[op]).toHaveBeenCalledTimes(1)
    })

    it('rejects under the code, with both reasons, when both transports fail', async () => {
      sseMock[op].mockRejectedValue(new Error('sse fail'))
      wsMock[op].mockRejectedValue(new Error('ws fail'))

      const failure = await call(composite).catch((error: unknown) => error)

      expectGenericServiceUnavailable(failure)
      expect((failure as Error).message).toBe(
        `[CompositeTransport] REALTIME_TRANSPORT_UNAVAILABLE: ${op} failed on both transports`
      )
      expect((failure as { code?: unknown }).code).toBe('REALTIME_TRANSPORT_UNAVAILABLE')
      // The cause reads as both reasons, in the order the transports ran, which is what an operator
      // sees when the error is logged.
      expect(((failure as Error).cause as AggregateError).message).toBe('sse fail; ws fail')
      expect(((failure as Error).cause as AggregateError).errors.map(String)).toEqual([
        'Error: sse fail',
        'Error: ws fail'
      ])
      // The error carries both reasons, so they are not also logged as a partial failure.
      expect(warnSpy).not.toHaveBeenCalled()
      expect(sseMock[op]).toHaveBeenCalledTimes(1)
      expect(wsMock[op]).toHaveBeenCalledTimes(1)
    })
  })

  it('fanOut logs warn using reason directly when rejected value has no .message', async () => {
    // When the rejection reason is not an Error, the reason itself is used in the warn.
    sseMock.emitToUser.mockRejectedValue('raw-string-reason')
    await composite.emitToUser('u-1', 'evt', {})
    expect(warnSpy).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining('partially failed') })
    )
  })

  it('fanOut warn includes the op name emitToTenant', async () => {
    sseMock.emitToTenant.mockRejectedValue(new Error('sse-tenant-down'))
    await composite.emitToTenant('t-1', 'evt', {})
    expect(warnSpy).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining('emitToTenant') })
    )
  })

  it('fanOut warn includes the op name emitToRoom', async () => {
    sseMock.emitToRoom.mockRejectedValue(new Error('sse-room-down'))
    await composite.emitToRoom('room:x', 'evt', {})
    expect(warnSpy).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining('emitToRoom') })
    )
  })

  it('fanOut warn includes the op name broadcast', async () => {
    sseMock.broadcast.mockRejectedValue(new Error('sse-broadcast-down'))
    await composite.broadcast('evt', {})
    expect(warnSpy).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining('broadcast') })
    )
  })

  it('fanOut warn includes the op name emitToUser', async () => {
    sseMock.emitToUser.mockRejectedValue(new Error('sse-user-down'))
    await composite.emitToUser('u-1', 'evt', {})
    expect(warnSpy).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining('emitToUser') })
    )
  })

  // Kills L89 StringLiteral: `'broadcast'` → `""`.
  // Existing test error contains 'broadcast' so passes mutation; this one uses neutral error msg.
  it('fanOut warn for broadcast names the operation even when the error message does not contain broadcast', async () => {
    sseMock.broadcast.mockRejectedValue(new Error('transport-down'))
    await composite.broadcast('evt', {})
    expect(warnSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        op: 'broadcast',
        message: 'Composite broadcast partially failed'
      })
    )
  })

  it('fanOut warn contains the raw rejection reason when the reason has no .message', async () => {
    // Kills ?? → && mutation: without ??, undefined && reason = undefined, not the reason string.
    sseMock.emitToUser.mockRejectedValue('sentinel-reason-value')
    await composite.emitToUser('u-1', 'evt', {})
    expect(warnSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        err: 'sentinel-reason-value'
      })
    )
  })

  // Scenario: each combination of the two transports' answers. Expected: `true` only when both had a path to
  // other instances. Why: a client of the transport without one would be missed there.
  it.each([
    [true, true, true],
    [true, false, false],
    [false, true, false],
    [false, false, false]
  ])('emitReporting over sse %s and ws %s answers %s', async (sse, ws, both) => {
    sseMock.emitReporting.mockResolvedValue(sse)
    wsMock.emitReporting.mockResolvedValue(ws)
    const aim = { kind: 'all' } as const

    await expect(composite.emitReporting(aim, 'evt', 1)).resolves.toBe(both)

    expect(sseMock.emitReporting).toHaveBeenCalledWith(aim, 'evt', 1)
    expect(wsMock.emitReporting).toHaveBeenCalledWith(aim, 'evt', 1)
  })

  // Scenario: one transport fails. Expected: the other is still asked, the failure is logged under the
  // operation's name, and the answer is `false`.
  it('emitReporting answers false when one transport fails', async () => {
    sseMock.emitReporting.mockRejectedValue(new Error('down'))

    await expect(composite.emitReporting({ kind: 'all' }, 'evt', 1)).resolves.toBe(false)

    expect(wsMock.emitReporting).toHaveBeenCalled()
    expect(warnSpy).toHaveBeenCalledWith(expect.objectContaining({ op: 'emitReporting' }))
  })

  // Scenario: the WebSocket side fails while the SSE side takes the event. Expected: `false`, because
  // a transport that did not take it is a path that was missed.
  it('emitReporting answers false when only the websocket transport fails', async () => {
    wsMock.emitReporting.mockRejectedValue(new Error('down'))

    await expect(composite.emitReporting({ kind: 'all' }, 'evt', 1)).resolves.toBe(false)

    expect(sseMock.emitReporting).toHaveBeenCalled()
  })

  // Scenario: a room name the library refuses. Expected: the call rejects before either transport is asked.
  it('emitReporting refuses a bad room name before either transport', async () => {
    await expect(composite.emitReporting({ kind: 'room', roomId: '' }, 'evt', 1)).rejects.toThrow(
      /emitToRoom/
    )

    expect(sseMock.emitReporting).not.toHaveBeenCalled()
    expect(wsMock.emitReporting).not.toHaveBeenCalled()
  })
})
