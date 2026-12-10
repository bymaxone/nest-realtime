/**
 * @fileoverview What each cleanup call leaves behind when it runs: places given back, timers that are cleared or do not
 * hold the process, and entries that are forgotten.
 * @layer utils
 */
import { Logger } from '@nestjs/common'
import RedisMock from 'ioredis-mock'
import { replaceABuiltin } from '../../../test/support/replaced-builtin'
import { redisFake } from '../../../test/support/redis-fake'
import {
  build as buildHandler,
  mkHeartbeat,
  mkOptions,
  mkReq,
  mkRes,
  mkTransport
} from '../../../test/fixtures/sse/subscription-harness'
import { build as buildTransport, addConn } from '../../../test/fixtures/sse/transport-harness'
import { RedisRealtimePubSub } from '../pubsub/redis-realtime-pubsub'
import { ReauthenticationService } from '../services/reauthentication.service'
import { EventReplayBuffer } from '../transports/sse/event-replay-buffer'
import { HeartbeatService } from '../transports/sse/heartbeat.service'
import { OutboundBacklog } from '../transports/sse/outbound-backlog'
import { runHook } from './run-hook'
import { withinDeadline } from './within-deadline'

let restore: (() => void) | undefined

afterEach(() => {
  restore?.()
  restore = undefined
  jest.useRealTimers()
  jest.restoreAllMocks()
})

/** Whether each timer `run` armed through `timer` holds the process; each is cleared once it has said so. */
async function holds(timer: 'setTimeout' | 'setInterval', run: () => unknown): Promise<boolean[]> {
  const spy = jest.spyOn(global, timer)
  await run()
  const timers = spy.mock.results.map((result) => result.value as NodeJS.Timeout)
  spy.mockRestore()
  return timers.map((armed) => {
    const held = armed.hasRef()
    clearTimeout(armed)
    return held
  })
}

describe('the place a handshake holds', () => {
  function setup(over: Record<string, unknown>) {
    const release = jest.fn()
    const transport = mkTransport({ admit: () => ({ release, renew: jest.fn() }), ...over })
    return {
      release,
      transport,
      handler: buildHandler(transport, mkHeartbeat(), mkOptions())
    }
  }

  // Scenario: shutdown begins while the request is authenticated. Expected: the request is refused and its place is
  // given back.
  it('is given back when shutdown began during authentication', async () => {
    const { release, transport, handler } = setup({
      authenticate: jest.fn(async () => {
        Object.assign(transport, { shuttingDown: true })
        return { userId: 'u1' }
      })
    })

    await expect(handler.handle(mkReq(), mkRes())).rejects.toBeDefined()

    expect(release).toHaveBeenCalledTimes(1)
  })

  // Scenario: a built-in is replaced while the stream is built. Expected: the stream is not handed over and the place is
  // given back.
  it('is given back when the stream cannot be handed over', async () => {
    const { release, handler } = setup({
      getReplayEvents: jest.fn(() => {
        restore = replaceABuiltin()
        return []
      })
    })

    let failure: unknown
    try {
      await handler.handle(mkReq({ headers: { 'last-event-id': 'e1' } }), mkRes())
    } catch (error) {
      failure = error
    }

    expect(failure).toMatchObject({ code: 'REALTIME_TRANSPORT_UNAVAILABLE' })
    expect(release).toHaveBeenCalledTimes(1)
  })

  // Scenario: shutdown begins between the handshake and the subscription. Expected: the stream completes and the place
  // is given back.
  it('is given back when the stream is subscribed during shutdown', async () => {
    const { release, transport, handler } = setup({})
    const stream = await handler.handle(mkReq(), mkRes())
    Object.assign(transport, { shuttingDown: true })
    const complete = jest.fn()

    stream.subscribe({ complete })

    expect(complete).toHaveBeenCalled()
    expect(release).toHaveBeenCalledTimes(1)
  })
})

describe('timers that must not hold the process', () => {
  // Scenario: each timer the library arms for its own bookkeeping. Expected: none of them keeps the process alive.
  it('leaves the keepalive unreferenced', async () => {
    const heartbeat = new HeartbeatService()

    const held = await holds('setInterval', () =>
      heartbeat.start('c1', { write: jest.fn() }, 30_000)
    )

    expect(held).toEqual([false])
  })

  it('leaves the reauthentication schedule unreferenced', async () => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined)
    const service = new ReauthenticationService(
      {} as never,
      {} as never,
      { authenticate: async () => null, revalidate: async () => null } as never,
      { reauthenticationPolicy: { intervalSeconds: 60 } } as never
    )

    const held = await holds('setInterval', () => service.onModuleInit())

    expect(held).toEqual([false])
  })

  it('leaves the deadline of a hook unreferenced', async () => {
    const held = await holds('setTimeout', () => runHook(() => undefined, 60_000))

    expect(held).toEqual([false])
  })

  it('leaves the wait for the publisher unreferenced', async () => {
    const client = redisFake(new RedisMock())
    const sub = redisFake(new RedisMock())
    jest.spyOn(client, 'duplicate').mockReturnValue(sub)
    Object.defineProperty(client, 'status', { value: 'connecting', writable: true })
    const spy = jest.spyOn(global, 'setTimeout')

    const subscribed = new RedisRealtimePubSub({ client }).subscribe(() => undefined)
    // The publisher's wait is armed once SUBSCRIBE has been answered.
    const once = jest.spyOn(client, 'once')
    for (let turn = 0; turn < 200 && once.mock.calls.length === 0; turn += 1) {
      await new Promise((resolve) => setImmediate(resolve))
    }
    expect(once).toHaveBeenCalled()
    const own = spy.mock.calls.flatMap((call, index) =>
      call[1] === 2_000 ? [spy.mock.results[index]?.value as NodeJS.Timeout] : []
    )

    expect(own.length).toBeGreaterThan(1)
    expect(own.filter((timer) => timer.hasRef())).toEqual([])
    client.emit('ready')
    await subscribed
  })

  it('leaves the wait for SUBSCRIBE unreferenced', async () => {
    const client = redisFake(new RedisMock())
    const sub = redisFake(new RedisMock())
    jest.spyOn(client, 'duplicate').mockReturnValue(sub)
    const pubsub = new RedisRealtimePubSub({ client })
    const spy = jest.spyOn(global, 'setTimeout')

    await pubsub.subscribe(() => undefined)
    const own = spy.mock.calls.flatMap((call, index) =>
      call[1] === 2_000 ? [spy.mock.results[index]?.value as NodeJS.Timeout] : []
    )

    expect(own.length).toBeGreaterThan(0)
    expect(own.filter((timer) => timer.hasRef())).toEqual([])
  })
})

describe('what is cleared once it is no longer needed', () => {
  // Scenario: a built-in is replaced as the deadline of a call is armed. Expected: the call is refused and the deadline
  // does not outlive the refusal.
  it('clears the deadline of a wait that is refused once armed', async () => {
    jest.useFakeTimers()
    const arm = global.setTimeout
    jest.spyOn(global, 'setTimeout').mockImplementationOnce((run, ms) => {
      restore = replaceABuiltin()
      return arm(run, ms)
    })

    expect(() =>
      withinDeadline(new Promise<void>(() => undefined), 60_000, {
        timeoutError: () => new Error('late')
      })
    ).toThrow(expect.objectContaining({ code: 'REALTIME_TRANSPORT_UNAVAILABLE' }))

    expect(jest.getTimerCount()).toBe(0)
  })

  // Scenario: one keepalive is stopped twice, and all are stopped before one is stopped again. Expected: a timer that
  // was cleared is not cleared again, so no entry is kept for it.
  it('forgets a keepalive once it is stopped', () => {
    const heartbeat = new HeartbeatService()
    heartbeat.start('c1', { write: jest.fn() }, 30_000)
    heartbeat.start('c2', { write: jest.fn() }, 30_000)
    const cleared = jest.spyOn(global, 'clearInterval')

    heartbeat.stop('c1')
    heartbeat.stop('c1')
    heartbeat.stopAll()
    heartbeat.stop('c2')

    expect(cleared).toHaveBeenCalledTimes(2)
  })

  // Scenario: an SSE connection is unregistered. Expected: its keepalive is stopped.
  it('stops the keepalive of a connection that is gone', async () => {
    const { transport, connections, heartbeat } = buildTransport()
    addConn(connections, { connectionId: 'c1', userId: 'u1' })
    const stopped = jest.spyOn(heartbeat, 'stop')

    await transport.unregisterConnection('c1')

    expect(stopped).toHaveBeenCalledWith('c1')
  })

  // Scenario: the socket accepted everything that was counted, and nothing else is sent. Expected: asking what is queued
  // answers nothing and lets go of what was held for it.
  it('lets go of what the socket has taken when it is asked', () => {
    let written = 0
    const backlog = new OutboundBacklog({ maxBytes: 1_000, maxEvents: 10 } as never, {
      written: () => written,
      buffered: () => 0
    })
    backlog.admit(100)
    written = 100

    expect(backlog.queuedBytes).toBe(0)
    expect(backlog.retained).toBe(0)
  })

  // Scenario: a user has been gone for longer than the replay window when another connects. Expected: the first one's
  // buffer is dropped then, without anyone reading it.
  it('drops an expired replay buffer when another connection opens', () => {
    let now = 0
    jest.spyOn(performance, 'now').mockImplementation(() => now)
    const replay = new EventReplayBuffer({ sse: { replayTtlMs: 10 } } as never)
    replay.open('gone')
    replay.close('gone')
    now = 11

    replay.open('other')

    expect((Reflect.get(replay, 'rings') as Map<string, unknown>).has('gone')).toBe(false)
  })

  // Scenario: a subscription fails while its client is created, and a later one succeeds. Expected: a message reaches
  // the second handler only.
  it('forgets the handler of a subscription that failed', async () => {
    const client = redisFake(new RedisMock())
    const sub = redisFake(new RedisMock())
    const duplicate = jest.spyOn(client, 'duplicate')
    duplicate.mockImplementationOnce(() => {
      throw new Error('no client')
    })
    duplicate.mockReturnValue(sub)
    const pubsub = new RedisRealtimePubSub({ client })
    const failed = jest.fn()
    const kept = jest.fn()

    await expect(pubsub.subscribe(failed)).rejects.toBeDefined()
    await pubsub.subscribe(kept)

    expect((Reflect.get(pubsub, 'handlers') as Set<unknown>).has(failed)).toBe(false)
  })
})
