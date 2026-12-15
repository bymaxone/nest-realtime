/**
 * @fileoverview The WebSocket transport's reporting emit answers whether the server carries events elsewhere.
 * @layer transport
 */
import 'reflect-metadata'
import { RoomRegistry } from '../../../server/services/room-registry.service'
import type { EmitAim } from '../../../server/transports/reporting-transport.interface'
import * as adapter from './realtime-io-adapter'
import { WebSocketTransport } from './websocket.transport'

/** A transport with only what an emit uses: no server yet. */
function transport(): WebSocketTransport {
  return new WebSocketTransport(
    { all: () => [] } as never,
    new RoomRegistry(),
    {} as never,
    {},
    {} as never
  )
}

describe('WebSocketTransport.emitReporting', () => {
  afterEach(() => {
    jest.restoreAllMocks()
  })

  // Scenario: a namespace of a server, with and without the Redis adapter. Expected: the answer is the adapter's
  // presence, asked of the server that owns the namespace.
  it.each([true, false])('answers %s as the server has the adapter or not', async (installed) => {
    const root = {}
    const has = jest.spyOn(adapter, 'hasRedisAdapter').mockReturnValue(installed)
    const emit = jest.fn()
    const subject = transport()
    subject.setServer({ server: root, emit } as never)

    await expect(subject.emitReporting({ kind: 'all' }, 'e', 1)).resolves.toBe(installed)

    expect(emit).toHaveBeenCalledWith('e', 1)
    expect(has).toHaveBeenCalledWith(root)
  })

  // Scenario: no server is attached yet. Expected: `false`, with nothing sent.
  it('answers false before a server is attached', async () => {
    await expect(transport().emitReporting({ kind: 'all' }, 'e', 1)).resolves.toBe(false)
  })

  // Scenario: an aim whose tenant or user holds an unpaired surrogate, and a revocation of such a user.
  // Expected: refused with REALTIME_AUTH_FAILED and nothing sent, whether or not a server is attached,
  // so a call that does not come through `RealtimeService` is held to the same rule. A valid pair
  // and U+FFFD are sent.
  it.each([
    [{ kind: 'user', userId: 'u-\uD800' }],
    [{ kind: 'tenant', tenantId: 't-\uDC00' }],
    [{ kind: 'tenant-user', tenantId: 't-\uD800', userId: 'u1' }],
    [{ kind: 'tenant-user', tenantId: 't1', userId: 'u-\uD800' }]
  ] as [EmitAim][])('refuses the ill-formed aim %j and sends nothing', async (aim) => {
    const to = jest.fn()
    const subject = transport()
    subject.setServer({ to, emit: jest.fn() } as never)

    await expect(subject.emitReporting(aim, 'e', 1)).rejects.toMatchObject({
      code: 'REALTIME_AUTH_FAILED'
    })
    expect(to).not.toHaveBeenCalled()
  })

  it('sends to a name that holds a valid pair or U+FFFD', async () => {
    const emit = jest.fn()
    const to = jest.fn().mockReturnValue({ emit })
    const subject = transport()
    subject.setServer({ to } as never)

    await subject.emitReporting({ kind: 'tenant', tenantId: 't-\u{10000}\uFFFD' }, 'e', 1)

    expect(to).toHaveBeenCalledWith('tenant:t-\u{10000}\uFFFD')
  })

  it('refuses to revoke a user whose id is ill-formed, before the server is asked', async () => {
    const inRoom = jest.fn()
    const subject = transport()
    subject.setServer({ in: inRoom } as never)

    await expect(subject.disconnectUser('u-\uD800')).rejects.toMatchObject({
      code: 'REALTIME_AUTH_FAILED',
      message: expect.stringContaining('disconnectUser: `userId` must be well-formed UTF-16')
    })
    expect(inRoom).not.toHaveBeenCalled()
  })
})
