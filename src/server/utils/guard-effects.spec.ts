/**
 * @fileoverview What each check of the built-ins keeps from happening: with one replaced, the operation is refused before
 * it takes an event id, publishes, reads a store, counts a handshake or joins a room.
 * @layer test
 */
import { Subject } from 'rxjs'
import RedisMock from 'ioredis-mock'
import {
  mkHeartbeat,
  mkOptions,
  mkReq,
  mkRes,
  mkTransport
} from '../../../test/fixtures/sse/subscription-harness'
import { build } from '../../../test/fixtures/sse/transport-harness'
import { transportFake } from '../../../test/support/partial-fakes'
import { redisFake } from '../../../test/support/redis-fake'
import { replaceABuiltin, underReplacement } from '../../../test/support/replaced-builtin'
import { OfflineQueueDeliveryService } from '../offline-queue/offline-queue-delivery.service'
import { fromClient } from '../pubsub/redis-failure'
import { RedisRealtimePubSub } from '../pubsub/redis-realtime-pubsub'
import {
  AuthenticationGate,
  AuthenticationUnavailableError
} from '../services/authentication-gate.service'
import { EventIdGenerator } from '../services/event-id-generator.service'
import { RealtimeService } from '../services/realtime.service'
import { SseSubscriptionHandler } from '../transports/sse/sse-subscription.handler'

const REFUSED = { code: 'REALTIME_TRANSPORT_UNAVAILABLE' }

let restore: (() => void) | undefined

afterEach(() => {
  restore?.()
  restore = undefined
  jest.restoreAllMocks()
})

describe('the service, with a built-in replaced', () => {
  // Scenario: each room or revocation call of the service while a built-in is replaced, the room ones with a name that
  // would be turned down on its own. Expected: the built-ins refusal comes first, and the transport, which an
  // application can supply, is never asked.
  it.each([
    ['joinRoom', (service: RealtimeService) => service.joinRoom('c1', '')],
    ['leaveRoom', (service: RealtimeService) => service.leaveRoom('c1', '')],
    ['disconnectUser', (service: RealtimeService) => service.disconnectUser('u1')]
  ] as const)('%s does not reach the transport', async (method, call) => {
    const asked = jest.fn().mockResolvedValue(undefined)
    const service = new RealtimeService(transportFake({ kind: 'sse', [method]: asked }))

    const failure = await underReplacement(() => call(service))

    expect(failure).toMatchObject(REFUSED)
    expect(asked).not.toHaveBeenCalled()
  })
})

describe('the SSE transport, with a built-in replaced', () => {
  type Transport = ReturnType<typeof build>['transport']

  // Scenario: each emit while a built-in is replaced. Expected: refused before an event id is taken or anything is
  // published.
  it.each([
    ['emitToUser', (t: Transport) => t.emitToUser('u1', 'evt', 1)],
    ['emitToTenant', (t: Transport) => t.emitToTenant('t1', 'evt', 1)],
    ['emitToRoom', (t: Transport) => t.emitToRoom('room', 'evt', 1)],
    ['broadcast', (t: Transport) => t.broadcast('evt', 1)]
  ] as const)('%s takes no event id and publishes nothing', async (_name, call) => {
    const { transport, publish } = build()
    const next = jest.spyOn(EventIdGenerator.prototype, 'next')

    const failure = await underReplacement(() => call(transport))

    expect(failure).toMatchObject(REFUSED)
    expect(next).not.toHaveBeenCalled()
    expect(publish).not.toHaveBeenCalled()
  })

  // Scenario: a revocation of a connection or a user this instance does not hold. Expected: refused, and nothing is
  // handed to the bus.
  it.each([
    ['disconnect', (t: Transport) => t.disconnect('elsewhere')],
    ['disconnectUser', (t: Transport) => t.disconnectUser('u1')]
  ] as const)('%s publishes no revocation', async (_name, call) => {
    const { transport, publish } = build()

    const failure = await underReplacement(() => call(transport))

    expect(failure).toMatchObject(REFUSED)
    expect(publish).not.toHaveBeenCalled()
  })

  // Scenario: a call that has nothing to act on, the room one with a name that would be turned down on its own.
  // Expected: the built-ins refusal, ahead of any other answer.
  it.each([
    ['joinRoom', (t: Transport) => t.joinRoom('elsewhere', '')],
    ['leaveRoom', (t: Transport) => t.leaveRoom('elsewhere', '')],
    ['disconnectUserLocal', (t: Transport) => t.disconnectUserLocal('nobody')]
  ] as const)('%s is refused first', async (_name, call) => {
    const { transport } = build()

    expect(await underReplacement(() => call(transport))).toMatchObject(REFUSED)
  })

  // Scenario: a built-in is replaced during a registration, after its first check. Expected: no room is joined.
  it('joins no room when a built-in is replaced during the registration', async () => {
    const { transport, replay, rooms } = build()
    jest.spyOn(replay, 'open').mockImplementation(() => {
      restore = replaceABuiltin()
    })
    const join = jest.spyOn(rooms, 'join')

    let failure: unknown
    try {
      await transport.registerConnection({
        connectionId: 'c1',
        auth: { userId: 'u1' },
        subject: new Subject(),
        close$: new Subject(),
        ip: '127.0.0.1',
        userAgent: undefined
      })
    } catch (error) {
      failure = error
    }

    expect(failure).toMatchObject(REFUSED)
    expect(join).not.toHaveBeenCalled()
  })
})

describe('the SSE handler, with a built-in replaced while the queue is read', () => {
  // Scenario: the second read of the queue answers, and by then a built-in is replaced. Expected: the request is
  // refused before the replay ring is read.
  it('reads no replay ring', async () => {
    const transport = mkTransport()
    const handler = new SseSubscriptionHandler(transport, mkHeartbeat(), mkOptions())
    jest.spyOn(handler as never, 'readAppended').mockImplementation(() => {
      restore = replaceABuiltin()
      return Promise.resolve([]) as never
    })

    await expect(
      handler.handle(mkReq({ headers: { 'last-event-id': 'e1' } }), mkRes())
    ).rejects.toMatchObject(REFUSED)
    expect(transport.getReplayEvents).not.toHaveBeenCalled()
  })
})

describe('the SSE handler, with a built-in replaced as the connection registers', () => {
  // Scenario: the registration answers, and by then a built-in is replaced. Expected: the stream ends in an error and
  // the connection is not completed: no heartbeat starts.
  it('does not complete the connection', async () => {
    const heartbeat = mkHeartbeat()
    const transport = mkTransport({
      emitConnectionEvent: false,
      registerConnection: jest.fn(() => {
        restore = replaceABuiltin()
        return Promise.resolve()
      })
    })
    const handler = new SseSubscriptionHandler(transport, heartbeat, mkOptions())
    const stream = await handler.handle(mkReq(), mkRes())

    const ended = await new Promise<unknown>((resolve) => {
      stream.subscribe({ error: resolve })
      setImmediate(() => resolve(undefined))
    })

    expect(ended).toBeInstanceOf(Error)
    expect(heartbeat.start).not.toHaveBeenCalled()
  })
})

describe('the offline queue, with a built-in replaced', () => {
  // Scenario: a reconnect asks for its gap when no more reads may wait. Expected: the built-ins refusal, not the
  // timeout a full queue answers, and the store is not read.
  it('refuses before the read is counted', async () => {
    const retrieveSince = jest.fn().mockResolvedValue([])
    const delivery = new OfflineQueueDeliveryService({ retrieveSince } as never, undefined, {
      maxPendingHandshakes: 0
    } as never)

    const failure = await underReplacement(() => delivery.retrieveGap('u1', 'e1'))

    expect(failure).toMatchObject(REFUSED)
    expect(retrieveSince).not.toHaveBeenCalled()
  })
})

describe('the offline queue, with a built-in replaced before the second read', () => {
  // Scenario: the second read of a reconnect, made when no built-in was replaced at the first. Expected: the built-ins
  // refusal, and the store is not read.
  it('does not read the store', async () => {
    const retrieveSince = jest.fn().mockResolvedValue([])
    const delivery = new OfflineQueueDeliveryService(
      { retrieveSince } as never,
      undefined,
      {} as never
    )

    const failure = await underReplacement(() =>
      delivery.retrieveAppended('u1', 'e1', { events: [], degraded: false } as never)
    )

    expect(failure).toMatchObject(REFUSED)
    expect(retrieveSince).not.toHaveBeenCalled()
  })
})

describe('the authentication gate, with a built-in replaced', () => {
  // Scenario: a handshake arrives when no more may wait. Expected: the refusal is the built-ins one, not a saturated
  // answer the application would read as load.
  it('does not answer saturated', async () => {
    const gate = new AuthenticationGate(
      { maxPendingHandshakes: 0 } as never,
      { authenticate: jest.fn() } as never
    )

    const failure = await underReplacement(() => gate.authenticate({} as never))

    expect(failure).toMatchObject(REFUSED)
    expect(failure).not.toBeInstanceOf(AuthenticationUnavailableError)
  })

  // Scenario: a handshake arrives with room to wait while a built-in is replaced. Expected: refused, and the
  // authenticator is not asked.
  it('does not ask the authenticator', async () => {
    const authenticate = jest.fn()
    const gate = new AuthenticationGate({} as never, { authenticate } as never)

    const failure = await underReplacement(() => gate.authenticate({} as never))

    expect(failure).toMatchObject(REFUSED)
    expect(authenticate).not.toHaveBeenCalled()
  })
})

describe('the Redis client calls, with a built-in replaced', () => {
  // Scenario: a call into the client throws. Expected: the library's refusal, not the client's reduced failure.
  it('refuses instead of reducing what the client threw', async () => {
    const failure = await underReplacement(() =>
      fromClient(() => {
        throw new Error('client')
      }, 'PUBLISH')
    )

    expect(failure).toMatchObject(REFUSED)
  })

  // Scenario: PUBLISH is rejected, and by then a built-in is replaced. Expected: the same refusal.
  it('refuses instead of reducing a rejected PUBLISH', async () => {
    const client = {
      status: 'ready',
      publish: () =>
        new Promise((_resolve, reject) => {
          setImmediate(() => {
            restore = replaceABuiltin()
            reject(new Error('READONLY'))
          })
        })
    }
    const pubsub = new RedisRealtimePubSub({ client: client as never })

    let failure: unknown
    try {
      await pubsub.publish({ op: 'broadcast', args: { event: 'x' }, origin: 'inst-1' })
    } catch (error) {
      failure = error
    }

    expect(failure).toMatchObject(REFUSED)
  })

  // Scenario: a built-in is replaced as the first SUBSCRIBE is sent, and what the client answers is not a promise.
  // Expected: the boot fails with the refusal as its cause, and the `then` of the answer is read only by the wait that
  // absorbs its rejection, never by the one that would take it as the server's confirmation.
  it('does not wait on the answer to SUBSCRIBE once a built-in is replaced', async () => {
    const client = redisFake(new RedisMock())
    const sub = redisFake(new RedisMock())
    jest.spyOn(client, 'duplicate').mockReturnValue(sub)
    let reads = 0
    const answer = {
      get then() {
        reads += 1
        return () => undefined
      }
    }
    jest.spyOn(sub, 'subscribe').mockImplementation(() => {
      restore = replaceABuiltin()
      return answer as never
    })

    let failure: unknown
    try {
      await new RedisRealtimePubSub({ client }).subscribe(() => undefined)
    } catch (error) {
      failure = error
    }

    expect(failure).toMatchObject({ cause: REFUSED })
    expect(reads).toBe(1)
  })
})
