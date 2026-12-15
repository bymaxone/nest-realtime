/**
 * @fileoverview The calls that name a tenant, a user or a room refuse a name with an unpaired surrogate.
 * @layer application
 *
 * Every layer that carries the name must read it as one string; an unpaired surrogate is not one,
 * so the call is refused before the transport sees it. A pair and U+FFFD stay accepted.
 */
import { REALTIME_ERROR_CODES } from '../../shared/constants/error-codes.constants'
import type { ITransport } from '../interfaces/transport.interface'
import { transportFake } from '../../../test/support/partial-fakes'
import { RealtimeService } from './realtime.service'

function mockTransport(): jest.Mocked<ITransport> {
  return transportFake({
    kind: 'sse',
    emitToUser: jest.fn().mockResolvedValue(undefined),
    emitToTenant: jest.fn().mockResolvedValue(undefined),
    emitToRoom: jest.fn().mockResolvedValue(undefined),
    joinRoom: jest.fn().mockResolvedValue(undefined),
    leaveRoom: jest.fn().mockResolvedValue(undefined),
    disconnectUser: jest.fn().mockResolvedValue(undefined)
  })
}

type Call = (service: RealtimeService, name: string) => Promise<void>

const CALLS: [string, string, Call][] = [
  ['emitToUser', 'userId', (s, n) => s.emitToUser(n, 'e', {})],
  ['emitToTenant', 'tenantId', (s, n) => s.emitToTenant(n, 'e', {})],
  ['emitToRoom', 'roomId', (s, n) => s.emitToRoom(n, 'e', {})],
  ['joinRoom', 'roomId', (s, n) => s.joinRoom('c1', n)],
  ['leaveRoom', 'roomId', (s, n) => s.leaveRoom('c1', n)],
  ['disconnectUser', 'userId', (s, n) => s.disconnectUser(n)]
]

describe('RealtimeService names with an unpaired surrogate', () => {
  // Scenario: a lone high or low surrogate. Expected: REALTIME_AUTH_FAILED naming the operation and
  // the field, not the value, and the transport is not called.
  it.each(CALLS)('%s refuses an ill-formed %s', async (operation, field, call) => {
    const transport = mockTransport()
    const service = new RealtimeService(transport, undefined as never)

    for (const name of ['x-\uD800', 'x-\uDC00']) {
      const failure: unknown = await call(service, name).then(
        () => undefined,
        (error: unknown) => error
      )
      expect(failure).toMatchObject({
        code: REALTIME_ERROR_CODES.AUTH_FAILED,
        message: expect.stringContaining(`${operation}: \`${field}\` must be well-formed UTF-16`)
      })
      expect(String((failure as Error).message)).not.toContain('x-')
    }
    for (const method of Object.values(transport)) {
      if (jest.isMockFunction(method)) expect(method).not.toHaveBeenCalled()
    }
  })

  // Scenario: an id that is not a string, whose text would hold an unpaired surrogate. Expected: this check
  // is for strings, so the value is passed on to the transport, which owns the other shapes.
  it.each([
    ['emitToUser', (s: RealtimeService, id: never) => s.emitToUser(id, 'e', {})],
    ['emitToTenant', (s: RealtimeService, id: never) => s.emitToTenant(id, 'e', {})]
  ] as const)(
    '%s leaves a value that is not a string to the transport',
    async (operation, call) => {
      const transport = mockTransport()
      const service = new RealtimeService(transport, undefined as never)
      const notAString = { toString: () => 'x-\uD800' } as never

      await call(service, notAString)

      expect(transport[operation]).toHaveBeenCalledTimes(1)
    }
  )

  // Scenario: a valid pair and the replacement character. Expected: both reach the transport.
  it.each(CALLS)('%s accepts a pair and U+FFFD in the %s', async (_operation, _field, call) => {
    const transport = mockTransport()
    const service = new RealtimeService(transport, undefined as never)

    await call(service, 'x-\u{10000}')
    await call(service, 'x-�')

    const calls = Object.values(transport).filter(
      (method) => jest.isMockFunction(method) && method.mock.calls.length > 0
    )
    expect(calls).toHaveLength(1)
    expect((calls[0] as jest.Mock).mock.calls).toHaveLength(2)
  })
})
