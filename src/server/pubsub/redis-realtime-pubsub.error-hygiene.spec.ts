/**
 * @fileoverview What `RedisRealtimePubSub` forwards of a Redis client error: the reply code and a
 * fixed library message, and nothing of the client's message, cause or command.
 * @layer test
 */
import { EventEmitter } from 'node:events'
import { inspect } from 'node:util'
import { Logger } from '@nestjs/common'
import { Redis } from 'ioredis'
import { FakeRespServer, healthyRedis } from '../../../test/fixtures/fake-resp-server'
import type { RespHandler } from '../../../test/fixtures/fake-resp-server'
import { handledAtCreation } from '../../../test/support/handled-at-creation'
import { untilEnded } from '../../../test/support/until-ended'
import { redisFake } from '../../../test/support/redis-fake'
import { redisFailure } from './redis-failure'
import { RedisRealtimePubSub } from './redis-realtime-pubsub'
import { PROBE_INTERVAL_MS, watchLiveness } from './watch-liveness'

// Upper case, because the fake server upper-cases the words it reads and some replies repeat them.
const PASSWORD = 'DUMMY_PASSWORD_ZQ9'
const PAYLOAD = 'DUMMY_PAYLOAD_K3V'
const USER = 'DUMMY_USER_M7Q'

const wrongPass: RespHandler = (command, socket) =>
  command[0] === 'HELLO' || command[0] === 'AUTH'
    ? '-WRONGPASS invalid username-password pair or user is disabled.\r\n'
    : healthyRedis(command, socket)

/** An error reply whose text holds the words of the command it answers. */
const repeatsArguments: RespHandler = (command, socket) =>
  command[0] === 'HELLO' || command[0] === 'AUTH'
    ? `-ERR unknown command '${command[0]}', with args beginning with: ${command.slice(1).join(' ')}\r\n`
    : healthyRedis(command, socket)

/** An error text whose first word is not shaped like a reply code. */
const freeText: RespHandler = (command, socket) =>
  command[0] === 'HELLO' || command[0] === 'AUTH'
    ? `-${command.at(-1)} was not accepted\r\n`
    : healthyRedis(command, socket)

/** Everything a value holds, its causes and non-enumerable properties included. */
function everything(value: unknown): string {
  return inspect(value, { depth: 12, showHidden: true })
}

function expectNoValues(value: unknown): void {
  const text = everything(value)
  for (const value of [PASSWORD, PAYLOAD, USER]) expect(text).not.toContain(value)
}

async function until(condition: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 300 && !condition(); attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  expect(condition()).toBe(true)
}

describe('RedisRealtimePubSub error hygiene', () => {
  let server: FakeRespServer
  let client: Redis
  let pubsub: RedisRealtimePubSub
  let warn: jest.SpyInstance
  // Closed after each case: a subscriber left open keeps reconnecting and jest never exits.
  let close: (() => Promise<void>) | undefined
  // The library's subscribers, duplicates of `client`: closed here too, so a case that failed before
  // it assigned `close` does not leave one reconnecting to a port a later spec's server is given.
  const subscribers: Redis[] = []

  beforeEach(async () => {
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined)
    server = new FakeRespServer()
    await server.start()
  })

  afterEach(async () => {
    try {
      await close?.()
    } finally {
      close = undefined
      const closed = [...subscribers.splice(0), client]
      for (const redis of closed) redis.disconnect()
      await server.stop()
      await untilEnded(closed)
      jest.restoreAllMocks()
    }
  })

  function connect(): RedisRealtimePubSub {
    client = new Redis({
      host: '127.0.0.1',
      port: server.port,
      password: PASSWORD,
      retryStrategy: () => 50
    })
    client.on('error', () => undefined)
    const duplicate = client.duplicate.bind(client)
    client.duplicate = (override) => {
      const sub = duplicate(override)
      subscribers.push(sub)
      return sub
    }
    pubsub = new RedisRealtimePubSub({ client })
    return pubsub
  }

  const logged = (): string => everything(warn.mock.calls)

  // A refused boot rejects with the reply code; the rejection and its cause hold nothing else.
  it.each([
    ['a wrong password', wrongPass, 'the Redis server replied WRONGPASS on SUBSCRIBE'],
    [
      'an error text that repeats the arguments',
      repeatsArguments,
      'the Redis server replied ERR on SUBSCRIBE'
    ],
    ['an error text with no code', freeText, 'the Redis server replied with an error on SUBSCRIBE']
  ])('rejects the boot on %s with the reply code only', async (_label, handler, message) => {
    server.respond(handler)
    const refusal = await connect()
      .subscribe(jest.fn())
      .then(
        (unsubscribe) => {
          close = unsubscribe
        },
        (error: unknown) => error
      )
    expectNoValues(refusal)
    expectNoValues(warn.mock.calls)
    expect(refusal).toMatchObject({
      code: 'REALTIME_PUBSUB_UNAVAILABLE',
      cause: { name: 'ReplyError', message }
    })
    expect((refusal as { cause: object }).cause).not.toHaveProperty('command')
  })

  // A boot that went on unready logs the refusal that arrives later, with the code only.
  it.each([
    ['a wrong password', wrongPass, 'WRONGPASS'],
    ['an error text that repeats the arguments', repeatsArguments, 'ERR']
  ])('logs %s met after the boot with the reply code only', async (_label, handler, code) => {
    await server.stop()
    close = await connect().subscribe(jest.fn())
    server.respond(handler)
    await server.start()
    await until(() => logged().includes('the server refused the subscription'))
    expectNoValues(warn.mock.calls)
    expect(logged()).toContain(`the Redis server replied ${code}`)
  })

  // A rejected PUBLISH rejects with the reply code and nothing of what was published.
  it('rejects a refused publish with the reply code only', async () => {
    server.respond((command, socket) =>
      command[0] === 'PUBLISH'
        ? "-OOM command not allowed when used memory > 'maxmemory'.\r\n"
        : healthyRedis(command, socket)
    )
    close = await connect().subscribe(jest.fn())
    const rejection = await pubsub
      .publish({ op: 'emit', target: { userId: USER }, event: 'e', data: PAYLOAD } as never)
      .then(
        () => undefined,
        (error: unknown) => error
      )
    expectNoValues(rejection)
    expect(rejection).toMatchObject({
      name: 'ReplyError',
      message: 'the Redis server replied OOM on PUBLISH'
    })
    expect(rejection).not.toHaveProperty('command')
  })

  // Of the client's own errors only a system error code is kept.
  it.each([
    ['no code', {}, 'the Redis client failed on PUBLISH'],
    ['a system code', { code: 'ECONNRESET' }, 'the Redis client failed (ECONNRESET) on PUBLISH'],
    [
      'a code that is free text',
      { code: PASSWORD.toLowerCase() },
      'the Redis client failed on PUBLISH'
    ]
  ])('reduces a client error with %s', async (_label, fields, message) => {
    const raised = Object.assign(new Error(`aborted ${PASSWORD}`), fields, {
      command: { name: 'publish', args: ['channel', PAYLOAD] }
    })
    client = new Redis({ lazyConnect: true })
    const fake = { status: 'ready', publish: jest.fn().mockRejectedValue(raised) }
    const rejection = await new RedisRealtimePubSub({ client: redisFake(fake) })
      .publish({ op: 'emit' } as never)
      .then(
        () => undefined,
        (error: unknown) => error
      )
    expect(rejection).toMatchObject({ name: 'Error', message })
    expect(rejection).not.toHaveProperty('command')
    expect(rejection).not.toHaveProperty('cause')
    expectNoValues(rejection)
  })

  // The command a reduced error names is the library's own constant: the host and the credential the
  // client's message carries stay out of the message and of its cause, whatever the command.
  it.each([
    ['PUBLISH', 'the Redis server replied ERR on PUBLISH'],
    ['SUBSCRIBE', 'the Redis server replied ERR on SUBSCRIBE']
  ] as const)('names %s and nothing the client text holds', (command, message) => {
    client = new Redis({ lazyConnect: true })
    // Built at run time, so that no credential URL is a literal in the source.
    const url = ['redis:', `//${USER}:${PASSWORD}@10.9.8.7:6379`].join('')
    const raised = Object.assign(new Error(`ERR connection to ${url} refused`), {
      name: 'ReplyError',
      command: { name: command.toLowerCase(), args: [url, PAYLOAD] },
      cause: new Error(url)
    })
    const reduced = redisFailure(raised, command)
    expect(reduced.message).toBe(message)
    expect(reduced).not.toHaveProperty('cause')
    expect(reduced).not.toHaveProperty('command')
    for (const text of [everything(reduced), reduced.message, String(reduced.stack)]) {
      for (const leaked of [url, '10.9.8.7', '6379', USER, PASSWORD, PAYLOAD]) {
        expect(text).not.toContain(leaked)
      }
    }
  })

  // A rejection can be any value, one that refuses to be read included.
  it.each([
    ['null', null],
    ['text', PASSWORD],
    [
      'an object that throws when read',
      Object.defineProperty({}, 'name', {
        get: () => {
          throw new Error(PASSWORD)
        }
      })
    ]
  ])('reduces a rejection that is %s', async (_label, raised) => {
    client = new Redis({ lazyConnect: true })
    const fake = { status: 'ready', publish: jest.fn().mockRejectedValue(raised) }
    const rejection = await new RedisRealtimePubSub({ client: redisFake(fake) })
      .publish({ op: 'emit' } as never)
      .then(
        () => undefined,
        (error: unknown) => error
      )
    expect(rejection).toMatchObject({
      name: 'Error',
      message: 'the Redis client failed on PUBLISH'
    })
    expectNoValues(rejection)
  })

  // A refusal the library raises about what the client returned is the library's, not the client's.
  it.each([
    [
      'a Proxy',
      () => new Proxy({}, {}),
      { code: 'REALTIME_TRANSPORT_UNAVAILABLE', message: expect.stringContaining('a Proxy') }
    ],
    [
      'a promise that cannot carry the engine constructor',
      () => Object.preventExtensions(Promise.resolve(1)),
      { name: 'TypeError', message: expect.stringContaining('cannot carry the engine') }
    ]
  ])('keeps its own refusal when the client returns %s', async (_label, result, refusal) => {
    client = new Redis({ lazyConnect: true })
    const fake = { status: 'ready', publish: jest.fn(result) }
    const rejection = await new RedisRealtimePubSub({ client: redisFake(fake) })
      .publish({ op: 'emit' } as never)
      .then(
        () => undefined,
        (error: unknown) => error
      )
    expect(rejection).toMatchObject(refusal)
  })

  // A client that throws instead of returning a promise raised a client error all the same.
  it('reduces an error the client throws synchronously', async () => {
    client = new Redis({ lazyConnect: true })
    const publish = jest.fn(() => {
      throw new Error(`refused ${PASSWORD}`)
    })
    const fake = { status: 'ready', publish }
    const rejection = await new RedisRealtimePubSub({ client: redisFake(fake) })
      .publish({ op: 'emit' } as never)
      .then(
        () => undefined,
        (error: unknown) => error
      )
    expect(rejection).toMatchObject({
      name: 'Error',
      message: 'the Redis client failed on PUBLISH'
    })
    expectNoValues(rejection)
  })
})

/** A rejection that throws, with the password in its text, on whatever is read from it. */
function hostile(): object {
  return new Proxy(
    {},
    {
      get: () => {
        throw new Error(PASSWORD)
      }
    }
  )
}

/**
 * A rejection with `value` that already has a handler. Jest formats a rejection nothing handled, and a hostile value
 * throws while it does, outside any test: the file then fails and names no test. With the handler in place, a library
 * that leaves the rejection unread is caught by the assertions of the test instead.
 */
function observedRejection(value: unknown): Promise<never> {
  const rejected = Promise.reject(value)
  rejected.catch(() => undefined)
  return rejected
}

const raise = (): never => {
  throw new Error(`refused ${PASSWORD}`)
}

/** The part of an ioredis client the bus calls, with each call replaceable. */
function fakeClient(calls: Record<string, unknown> = {}) {
  return Object.assign(new EventEmitter(), {
    status: 'ready',
    options: {},
    subscribe: jest.fn(() => Promise.resolve(1)),
    publish: jest.fn(() => Promise.resolve(1)),
    ping: jest.fn(() => Promise.resolve('PONG')),
    quit: jest.fn(() => Promise.resolve('OK')),
    connect: jest.fn(() => Promise.resolve()),
    disconnect: jest.fn(),
    ...calls
  })
}

describe('RedisRealtimePubSub with a client that raises anything', () => {
  let warn: jest.SpyInstance

  beforeEach(() => {
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined)
  })

  afterEach(() => {
    jest.useRealTimers()
    jest.restoreAllMocks()
  })

  const busOver = (pub: object, sub: object = fakeClient()): RedisRealtimePubSub =>
    new RedisRealtimePubSub({
      client: redisFake(
        Object.assign(pub, {
          duplicate: (pub as { duplicate?: unknown }).duplicate ?? (() => sub)
        })
      )
    })

  const settled = (work: Promise<unknown>): Promise<unknown> =>
    work.then(
      () => 'resolved',
      (error: unknown) => error
    )

  const turn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

  // The reads of the rejection are guarded, and nothing it answers is forwarded beyond a matched code.
  it.each([
    ['throws on every read', hostile],
    ['answers yes to every read', () => new Proxy({}, { get: () => true })]
  ])('reduces a publish rejection that %s', async (_label, raised) => {
    const value = raised()
    const publish = jest.fn(() => observedRejection(value))
    const rejection = await settled(
      busOver(fakeClient({ publish })).publish({ op: 'emit' } as never)
    )
    expect((rejection as Error).message).toBe('the Redis client failed on PUBLISH')
    expectNoValues(rejection)
  })

  // A client may answer with a thenable of its own; its rejection is the client's too.
  it('reduces the rejection of a thenable', async () => {
    const publish = jest.fn(() => ({
      then: (_resolve: unknown, reject: (error: Error) => void) => reject(new Error(PASSWORD))
    }))
    const rejection = await settled(
      busOver(fakeClient({ publish })).publish({ op: 'emit' } as never)
    )
    expect((rejection as Error).message).toBe('the Redis client failed on PUBLISH')
    expectNoValues(rejection)
  })

  // A call that throws instead of returning is reduced like a rejection.
  it.each([
    ['duplicate', { duplicate: raise }, {}, 'the Redis client failed'],
    ['the first SUBSCRIBE', {}, { subscribe: raise }, 'the Redis client failed on SUBSCRIBE'],
    ['connect', { status: 'wait', connect: raise }, {}, 'the Redis client failed']
  ])('reduces what %s throws on subscribe', async (_label, pubCalls, subCalls, message) => {
    const rejection = await settled(
      busOver(fakeClient(pubCalls), fakeClient(subCalls)).subscribe(jest.fn())
    )
    expect((rejection as Error).message).toBe(message)
    expectNoValues(rejection)
  })

  // The subscriber's error listener runs inside the client's emit: a throw there is uncaught.
  it('takes a hostile error event without throwing', async () => {
    const sub = fakeClient({ subscribe: jest.fn(() => new Promise(() => undefined)) })
    const bus = busOver(fakeClient(), sub)
    const boot = handledAtCreation(bus.subscribe(jest.fn()))
    await turn()
    expect(sub.listenerCount('error')).toBe(1)
    expect(() => sub.emit('error', hostile())).not.toThrow()
    const close = await boot
    expectNoValues(warn.mock.calls)
    await close()
  })

  // The first SUBSCRIBE can fail with anything, before the boot ends or after it.
  it('goes on unready when the first SUBSCRIBE rejects with a hostile value', async () => {
    const sub = fakeClient({ subscribe: jest.fn(() => observedRejection(hostile())) })
    const close = await busOver(fakeClient(), sub).subscribe(jest.fn())
    await turn()
    expectNoValues(warn.mock.calls)
    await close()
  })

  it('takes a hostile rejection of a SUBSCRIBE that arrives after the boot', async () => {
    let fail: (error: unknown) => void = () => undefined
    const subscribe = jest.fn(() =>
      handledAtCreation(
        new Promise((_resolve, reject) => {
          fail = reject
        })
      )
    )
    const sub = fakeClient({ subscribe })
    const boot = busOver(fakeClient(), sub).subscribe(jest.fn())
    await turn()
    sub.emit('close')
    const close = await boot
    fail(hostile())
    await turn()
    // It was not an error reply on a ready connection, so one more SUBSCRIBE was sent; the
    // `ready` that follows sends another, whose answer can be anything as well.
    subscribe.mockImplementation(() => observedRejection(hostile()))
    sub.emit('ready')
    await turn()
    expect(subscribe).toHaveBeenCalledTimes(3)
    expectNoValues(warn.mock.calls)
    await close()
  })

  // A PING rejection is classified without reading it directly: it is the client giving up.
  it('takes a hostile PING rejection as no answer', async () => {
    jest.useFakeTimers()
    const client = fakeClient({ ping: jest.fn(() => observedRejection(hostile())) })
    const silent = jest.fn()
    const stop = watchLiveness(redisFake(client), silent)
    client.emit('ready')
    await jest.advanceTimersByTimeAsync(PROBE_INTERVAL_MS + 10)
    expect(silent).toHaveBeenCalledTimes(1)
    stop()
  })

  // A `then` planted on the root prototype during the client call answers for an awaited object
  // that has none of its own. The publish is refused, whatever shape the client's result has.
  const thenable = { then: jest.fn() }
  it.each([
    ['a plain object', (): unknown => ({})],
    ['a thenable', (): unknown => thenable],
    ['a promise that resolves', (): unknown => Promise.resolve(1)],
    ['a promise that rejects', (): unknown => Promise.reject(new Error('from the client'))]
  ])('refuses a publish whose result is %s once a then is planted', async (_shape, result) => {
    thenable.then.mockClear()
    const publish = jest.fn(() => {
      const answer = result()
      Object.defineProperty(Object.prototype, 'then', {
        configurable: true,
        get() {
          Reflect.deleteProperty(Object.prototype, 'then')
          return (resolve: (value: unknown) => void) => resolve(undefined)
        }
      })
      return answer
    })
    let work: Promise<unknown>
    try {
      work = busOver(fakeClient({ publish })).publish({ op: 'emit' } as never)
    } finally {
      Reflect.deleteProperty(Object.prototype, 'then')
    }

    await expect(settled(work)).resolves.toMatchObject({
      code: 'REALTIME_TRANSPORT_UNAVAILABLE'
    })
    await turn()
    expect(thenable.then).not.toHaveBeenCalled()
  })
})

// The code is taken only where it is the whole code: an upper-case word that opens a reply, or a
// `code` that is a system code from end to end.
describe('redisFailure, what counts as a code', () => {
  it.each([
    [
      'an upper-case word further on in a reply',
      { name: 'ReplyError', message: 'user SECRET is refused' },
      'the Redis server replied with an error'
    ],
    [
      'a reply that is only the code',
      { name: 'ReplyError', message: 'LOADING' },
      'the Redis server replied LOADING'
    ],
    ['a code that only ends like a system code', { code: 'x_ESECRET' }, 'the Redis client failed'],
    [
      'a code that only starts like a system code',
      { code: 'ECONNRESET: detail' },
      'the Redis client failed'
    ]
  ])('reads %s', (_case, raised, message) => {
    expect(redisFailure(raised).message).toBe(message)
  })
})
