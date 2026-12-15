/**
 * @fileoverview RealtimeIoAdapter and the subscriber connection it opens for the Socket.IO Redis
 * adapter: closed with the adapter on one bound, released when the install fails, and guarded
 * against the rejections of the commands the Redis adapter never awaits.
 * @layer infrastructure
 */
import 'reflect-metadata'
import { EventEmitter } from 'node:events'
import { Logger } from '@nestjs/common'
import { IoAdapter } from '@nestjs/platform-socket.io'
import { REALTIME_OPTIONS_TOKEN } from '@bymax-one/nest-realtime/internal'
import type { BymaxRealtimeModuleOptions } from '@bymax-one/nest-realtime/internal'
import { lineOf } from '../../../../test/support/log-lines'
import { RealtimeIoAdapter, awaitAdapterBoot, hasRedisAdapter } from './realtime-io-adapter'

/** The refusal the boot window ended on, or nothing when the boot may go on. */
async function adapterBootRefusal(server: unknown): Promise<Error | undefined> {
  try {
    await awaitAdapterBoot(server)
  } catch (error) {
    return error as Error
  }
  return undefined
}

// The Redis adapter's constructor is replaced, so the subscriber stand-ins below are all it is given.
jest.mock('@socket.io/redis-adapter', () => ({ createAdapter: jest.fn().mockReturnValue({}) }), {
  virtual: true
})

/** How long closing waits for a subscriber's QUIT before it disconnects the connection. */
const QUIT_WAIT_MS = 2_000

/** What a stand-in for a subscriber connection offers: the closing calls and the four commands. */
interface Subscriber {
  quit: jest.Mock
  disconnect: jest.Mock
  subscribe: jest.Mock
  psubscribe: jest.Mock
  unsubscribe: jest.Mock
  punsubscribe: jest.Mock
}

/** A subscriber whose QUIT is `quit` and whose commands succeed. */
function subscriber(quit: () => Promise<unknown> = () => new Promise(() => undefined)): Subscriber {
  const ok = (): Promise<number> => Promise.resolve(1)
  return {
    quit: jest.fn(quit),
    disconnect: jest.fn(),
    subscribe: jest.fn(ok),
    psubscribe: jest.fn(ok),
    unsubscribe: jest.fn(ok),
    punsubscribe: jest.fn(ok)
  }
}

/** A caller's client whose `duplicate()` hands out `subscribers` in turn. */
function callerClient(...subscribers: unknown[]) {
  const duplicate = jest.fn()
  for (const next of subscribers) duplicate.mockReturnValueOnce(next)
  return {
    duplicate,
    quit: jest.fn(),
    disconnect: jest.fn(),
    subscribe: jest.fn(),
    unsubscribe: jest.fn()
  }
}

/** An adapter over `pubClient`; `createIOServer` of Nest's base class is replaced by a stub server. */
function adapterOver(pubClient: unknown): RealtimeIoAdapter {
  const options = { websocket: { redisAdapter: { pubClient } } } as BymaxRealtimeModuleOptions
  const app = { get: (token: symbol) => (token === REALTIME_OPTIONS_TOKEN ? options : undefined) }
  return new RealtimeIoAdapter(app as never)
}

/** Resolves with whether `promise` had settled once the microtasks queued so far have run. */
async function settled(promise: Promise<unknown>): Promise<boolean> {
  let done = false
  void promise.then(() => {
    done = true
  })
  await jest.advanceTimersByTimeAsync(0)
  return done
}

describe('RealtimeIoAdapter subscriber connection', () => {
  let warn: jest.SpyInstance

  beforeEach(() => {
    jest.spyOn(IoAdapter.prototype, 'createIOServer').mockImplementation(
      () =>
        ({
          adapter: jest.fn(),
          close: jest.fn().mockResolvedValue(undefined),
          of: jest.fn().mockReturnValue({ on: jest.fn() }),
          on: jest.fn()
        }) as never
    )
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined)
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
  })

  afterEach(() => {
    jest.useRealTimers()
    jest.restoreAllMocks()
  })

  describe('connection errors', () => {
    // Scenario: the subscriber emits errors, before and after the adapter is disposed. Expected: it
    // keeps one 'error' listener, and one line is logged that names the class only. Why: without a
    // listener ioredis prints the raw error itself.
    it('listens to the subscriber for as long as it exists, and logs its class once', async () => {
      const sub = Object.assign(
        new EventEmitter(),
        subscriber(async () => 'OK')
      )
      const adapter = adapterOver(callerClient(sub))
      adapter.createIOServer(0)
      const text = 'text-of-the-server-reply'

      expect(sub.listenerCount('error')).toBe(1)
      sub.emit('error', new TypeError(text))
      await adapter.dispose()
      expect(sub.listenerCount('error')).toBe(1)
      sub.emit('error', new TypeError(text))

      expect(warn).toHaveBeenCalledTimes(1)
      expect(warn.mock.calls[0]?.[0]).toEqual({
        event: 'REALTIME_ADAPTER_COMMAND_FAILED',
        message: 'Redis adapter subscriber connection failed (TypeError)'
      })
      expect(JSON.stringify(warn.mock.calls)).not.toContain(text)
    })

    // Scenario: the connection errors, and then Redis refuses a SUBSCRIBE. Expected: both are
    // logged. Why: a refused SUBSCRIBE leaves the instance deaf, whatever was logged before it.
    it('still logs a failed command after a connection error', async () => {
      const refused = subscriber()
      refused.subscribe.mockRejectedValue(new RangeError('NOPERM'))
      const sub = Object.assign(new EventEmitter(), refused)
      adapterOver(callerClient(sub)).createIOServer(0)

      expect(sub.listenerCount('error')).toBe(1)
      sub.emit('error', new TypeError('lost'))
      await expect(sub.subscribe('channel')).rejects.toThrow('NOPERM')

      expect(warn.mock.calls.map((call) => lineOf(call[0]))).toEqual([
        'Redis adapter subscriber connection failed (TypeError)',
        'Redis adapter subscriber SUBSCRIBE command failed (RangeError)'
      ])
    })
  })

  // Scenario: a server before and after the adapter is installed on it, and values that are no server. Expected:
  // only the installed one has the adapter. Why: a test emit reports from this whether it left the instance.
  it('says which server was given the Redis adapter', () => {
    const installed = adapterOver(callerClient(subscriber())).createIOServer(0)

    expect(hasRedisAdapter(installed)).toBe(true)
    expect(hasRedisAdapter({})).toBe(false)
    expect(hasRedisAdapter(null)).toBe(false)
    expect(hasRedisAdapter(undefined)).toBe(false)
  })

  describe('the boot window of the first SUBSCRIBE commands', () => {
    const { createAdapter } = jest.requireMock('@socket.io/redis-adapter') as {
      createAdapter: jest.Mock
    }

    /** The error class ioredis rejects an error reply with. */
    class ReplyError extends Error {
      override name = 'ReplyError'
    }

    /** Installs the adapter over `sub`, whose constructor sends `command` as the Redis adapter's own does. */
    function bootWith(sub: Subscriber, command: 'subscribe' | 'psubscribe' | 'unsubscribe') {
      createAdapter.mockImplementationOnce((_pub: unknown, subscriber: Subscriber) => {
        void subscriber[command]('channel')
        return {}
      })
      const adapter = adapterOver(callerClient(sub))
      const server = adapter.createIOServer(0)
      return { adapter, server }
    }

    // Scenario: the server refuses the adapter's SUBSCRIBE at boot. Expected: the boot refusal is the coded error that
    // names SUBSCRIBE, and the warning names it too. Why: a refused SUBSCRIBE leaves the instance deaf, as on the SSE bus.
    it('refuses the boot on a SUBSCRIBE the server refused, and names the command in the warning', async () => {
      const sub = subscriber()
      sub.subscribe.mockRejectedValue(new ReplyError('NOPERM no permissions'))
      const { server } = bootWith(sub, 'subscribe')

      const refusal = await adapterBootRefusal(server)

      expect(refusal?.message).toMatch(/REALTIME_REDIS_ADAPTER_FAILED: .*refused SUBSCRIBE/)
      expect(warn.mock.calls.map((call) => lineOf(call[0]))).toEqual([
        'Redis adapter subscriber SUBSCRIBE command failed (ReplyError)'
      ])
    })

    // Scenario: the boot is refused by the server's error reply. Expected: the subscriber the library duplicated is
    // disconnected once, and the caller's own client is neither quit nor disconnected. A later dispose does not close
    // the subscriber a second time. Why: a boot that fails never reaches the close of the application on its own, and
    // the SSE bus releases its subscriber on the same refusal.
    it('releases the subscriber it opened when the boot is refused, and never the caller client', async () => {
      const sub = subscriber()
      sub.subscribe.mockRejectedValue(new ReplyError('NOPERM no permissions'))
      const pub = callerClient(sub)
      createAdapter.mockImplementationOnce((_pub: unknown, subscriber: Subscriber) => {
        void subscriber.subscribe('channel')
        return {}
      })
      const adapter = adapterOver(pub)
      const server = adapter.createIOServer(0)

      await expect(adapterBootRefusal(server)).resolves.toBeInstanceOf(Error)
      expect(sub.disconnect).toHaveBeenCalledTimes(1)
      await adapter.dispose()

      expect(sub.disconnect).toHaveBeenCalledTimes(1)
      expect(sub.quit).not.toHaveBeenCalled()
      expect(pub.quit).not.toHaveBeenCalled()
      expect(pub.disconnect).not.toHaveBeenCalled()
    })

    // Scenario: the boot goes on, because the answer was no error reply. Expected: the subscriber stays open until the
    // adapter closes. Why: the release belongs to the refusal and to nothing else.
    it('keeps the subscriber when the boot is not refused', async () => {
      const sub = subscriber(async () => 'OK')
      const { adapter, server } = bootWith(sub, 'subscribe')

      await expect(adapterBootRefusal(server)).resolves.toBeUndefined()
      expect(sub.disconnect).not.toHaveBeenCalled()
      await adapter.dispose()

      expect(sub.quit).toHaveBeenCalledTimes(1)
    })

    // Scenario: the refused command is the PSUBSCRIBE. Expected: it names PSUBSCRIBE. Why: the adapter sends both, and
    // the operator has to know which one was refused.
    it('refuses the boot on a PSUBSCRIBE the server refused', async () => {
      const sub = subscriber()
      sub.psubscribe.mockRejectedValue(new ReplyError('NOPERM'))
      const { server } = bootWith(sub, 'psubscribe')

      await expect(adapterBootRefusal(server)).resolves.toEqual(
        expect.objectContaining({ message: expect.stringContaining('refused PSUBSCRIBE') })
      )
    })

    // Scenario: the error reply carries a host and a credential. Expected: neither is in the warning or the refusal.
    // Why: the operation name is added to the reduced text, and nothing else the client wrote is.
    it('puts no text of the client into the warning or the refusal', async () => {
      const sub = subscriber()
      sub.subscribe.mockRejectedValue(
        new ReplyError(`NOPERM ${['redis:', '//admin:hunter2@10.9.8.7:6379'].join('')}`)
      )
      const { server } = bootWith(sub, 'subscribe')

      const refusal = await adapterBootRefusal(server)

      const everything = JSON.stringify(warn.mock.calls) + String(refusal?.message)
      for (const secret of ['hunter2', '10.9.8.7', 'admin'])
        expect(everything).not.toContain(secret)
    })

    // Scenario: the UNSUBSCRIBE is refused. Expected: no boot refusal. Why: only the commands that make the instance
    // hear the others are the boot's.
    it('does not refuse the boot for an UNSUBSCRIBE', async () => {
      jest.useFakeTimers()
      const sub = subscriber(async () => 'OK')
      sub.unsubscribe.mockRejectedValue(new ReplyError('NOPERM'))
      const { server, adapter } = bootWith(sub, 'unsubscribe')

      await jest.advanceTimersByTimeAsync(2_000)

      await expect(adapterBootRefusal(server)).resolves.toBeUndefined()
      await adapter.dispose()
    })

    // Scenario: a server with no Redis adapter, and a value that is no server. Expected: nothing to refuse. Why: an
    // application without the Redis adapter has no window.
    it('has nothing to refuse for a server without a Redis adapter', async () => {
      await expect(adapterBootRefusal({})).resolves.toBeUndefined()
      await expect(adapterBootRefusal(undefined)).resolves.toBeUndefined()
    })

    // Scenario: the adapter is disposed with a command unanswered. Expected: no timer is left. Why: a closed adapter
    // holds no handle for a boot that is over.
    it('leaves no timer when the adapter is disposed inside the window', async () => {
      jest.useFakeTimers()
      const sub = subscriber(async () => 'OK')
      sub.subscribe.mockReturnValue(new Promise(() => undefined))
      const { adapter } = bootWith(sub, 'subscribe')

      await adapter.dispose()

      expect(jest.getTimerCount()).toBe(0)
    })

    // Scenario: the install fails after the window opened. Expected: no timer is left. Why: a failed install has no
    // dispose to end it.
    it('leaves no timer when the install fails', () => {
      jest.useFakeTimers()
      createAdapter.mockImplementationOnce(() => {
        throw new Error('adapter constructor exploded')
      })

      expect(() => adapterOver(callerClient(subscriber())).createIOServer(0)).toThrow(
        /REALTIME_REDIS_ADAPTER_FAILED/
      )

      expect(jest.getTimerCount()).toBe(0)
    })
  })

  describe('dispose', () => {
    // Scenario: two servers, so two subscribers, and a Redis that answers neither QUIT. Expected: both
    // have been asked to quit at once, the dispose is still pending one millisecond before the
    // bound, and at the bound it has settled with both disconnected. Why: Nest closes every server
    // at once, and a dead Redis must cost one bound for the application and not one per connection.
    it('closes every subscriber at once, on one bound', async () => {
      jest.useFakeTimers()
      const [first, second] = [subscriber(), subscriber()]
      const pub = callerClient(first, second)
      const adapter = adapterOver(pub)
      adapter.createIOServer(0)
      adapter.createIOServer(0)

      const disposing = adapter.dispose()
      await jest.advanceTimersByTimeAsync(0)
      expect(first.quit).toHaveBeenCalledTimes(1)
      expect(second.quit).toHaveBeenCalledTimes(1)
      await jest.advanceTimersByTimeAsync(QUIT_WAIT_MS - 1)
      expect(await settled(disposing)).toBe(false)
      await jest.advanceTimersByTimeAsync(1)

      expect(await settled(disposing)).toBe(true)
      expect(first.disconnect).toHaveBeenCalledTimes(1)
      expect(second.disconnect).toHaveBeenCalledTimes(1)
    })

    // Scenario: the QUIT is answered. Expected: no disconnect, and a second dispose does nothing.
    // Why: an answered QUIT has closed the connection, and a connection is closed once.
    it('leaves a subscriber whose QUIT was answered, and closes each one once', async () => {
      const sub = subscriber(async () => 'OK')
      const adapter = adapterOver(callerClient(sub))
      adapter.createIOServer(0)

      await adapter.dispose()
      await adapter.dispose()

      expect(sub.quit).toHaveBeenCalledTimes(1)
      expect(sub.disconnect).not.toHaveBeenCalled()
    })

    // Scenario: the caller's client, which the adapter publishes through and duplicated from.
    // Expected: it is neither quit nor disconnected, and its own commands are the ones it came with.
    // Why: it belongs to the caller, whose application may still be using it.
    it("never closes or changes the caller's client", async () => {
      const sub = subscriber(async () => 'OK')
      const pub = callerClient(sub)
      const commands = { subscribe: pub.subscribe, unsubscribe: pub.unsubscribe }
      const adapter = adapterOver(pub)
      adapter.createIOServer(0)

      await adapter.dispose()

      expect(pub.quit).not.toHaveBeenCalled()
      expect(pub.disconnect).not.toHaveBeenCalled()
      expect(pub.subscribe).toBe(commands.subscribe)
      expect(pub.unsubscribe).toBe(commands.unsubscribe)
    })

    // Scenario: a stand-in without the closing calls, as a mock of a client can be. Expected: the
    // dispose still settles. Why: one connection that cannot be closed must not fail the others'
    // close or the application's.
    it('settles when a subscriber cannot be closed', async () => {
      const adapter = adapterOver(callerClient({}))
      adapter.createIOServer(0)

      await expect(adapter.dispose()).resolves.toBeUndefined()
    })
  })

  describe('when the Redis adapter cannot be installed', () => {
    const { createAdapter } = jest.requireMock('@socket.io/redis-adapter') as {
      createAdapter: jest.Mock
    }

    // Scenario: the adapter's constructor throws after the subscriber was opened. Expected: the boot
    // fails with its own error, the subscriber is disconnected once, and a later dispose does not
    // touch it. Why: a failed install may never reach `dispose`, so the release stands on its own,
    // and the connection has no other owner.
    it('disconnects the subscriber it opened, and leaves it alone at dispose', async () => {
      const sub = subscriber()
      const adapter = adapterOver(callerClient(sub))
      createAdapter.mockImplementationOnce(() => {
        throw new Error('adapter constructor exploded')
      })

      expect(() => adapter.createIOServer(0)).toThrow(/REALTIME_REDIS_ADAPTER_FAILED/)
      await adapter.dispose()

      expect(sub.disconnect).toHaveBeenCalledTimes(1)
      expect(sub.quit).not.toHaveBeenCalled()
    })

    // Scenario: the release itself throws. Expected: the install failure is what is reported. Why:
    // a cleanup must never replace the error it runs for.
    it('reports the install failure when the release throws', () => {
      const sub = subscriber()
      sub.disconnect.mockImplementation(() => {
        throw new Error('release exploded')
      })
      const adapter = adapterOver(callerClient(sub))
      createAdapter.mockImplementationOnce(() => {
        throw new Error('adapter constructor exploded')
      })

      expect(() => adapter.createIOServer(0)).toThrow(/REALTIME_REDIS_ADAPTER_FAILED/)
    })
  })

  describe('the commands the Redis adapter does not await', () => {
    /** Installs the adapter over one subscriber and returns it, as the Redis adapter would see it. */
    function installed(sub: Subscriber): Subscriber {
      adapterOver(callerClient(sub)).createIOServer(0)
      return sub
    }

    // Scenario: a command that fails, awaited by a caller. Expected: the caller still sees the
    // rejection. Why: the guard is a handler attached beside the promise, and what returns to the
    // caller is the command's own promise.
    it('still rejects for a caller that awaits the command', async () => {
      const sub = subscriber()
      sub.subscribe.mockRejectedValue(new Error('refused'))
      installed(sub)

      await expect(sub.subscribe('channel')).rejects.toThrow('refused')
    })

    // Scenario: a command that fails and whose promise the Redis adapter drops, as it does for
    // `psubscribe` at boot and `unsubscribe` at close. Expected: no unhandled rejection reaches the
    // process. Why: an unhandled rejection ends a Node process, in the middle of whatever it is doing.
    // Then nothing is left unhandled: Jest fails the test with any rejection left unhandled in it.
    it('leaves no unhandled rejection when the promise is dropped', async () => {
      const sub = subscriber()
      sub.psubscribe.mockRejectedValue(new Error('Connection is closed.'))
      sub.unsubscribe.mockRejectedValue(new Error('Connection is closed.'))
      installed(sub)

      void sub.psubscribe('pattern')
      void sub.unsubscribe('channel')
      await new Promise((resolve) => setImmediate(resolve))
    })

    // Scenario: each of the four commands, alone, fails on its own and its promise is dropped.
    // Expected: one warning and no unhandled rejection, whichever command it was. Why: the guard
    // wraps the commands by name, so a command missing from the list is the one that would end the
    // process, and a case that fails several at once would hide it behind the warning of another.
    it.each(['subscribe', 'psubscribe', 'unsubscribe', 'punsubscribe'] as const)(
      'guards %s on its own',
      async (command) => {
        const sub = subscriber()
        sub[command].mockRejectedValue(new Error('Connection is closed.'))
        installed(sub)

        void sub[command]('x')
        await new Promise((resolve) => setImmediate(resolve))

        expect(warn).toHaveBeenCalledTimes(1)
      }
    )

    // Scenario: several failures on one connection, with a message that carries a host and a
    // credential. Expected: one warning, naming the error's class and nothing of its message. Why:
    // a dead Redis fails every command, and a connection error's message can hold what must not be
    // logged.
    it('warns once per connection, by class only', async () => {
      class RedisDown extends Error {}
      const sub = subscriber()
      const failure = new RedisDown('connect ECONNREFUSED redis://user:secret@10.0.0.9:6379')
      sub.subscribe.mockRejectedValue(failure)
      sub.psubscribe.mockRejectedValue(failure)
      sub.punsubscribe.mockRejectedValue(failure)
      installed(sub)

      await Promise.allSettled([sub.subscribe('a'), sub.psubscribe('b'), sub.punsubscribe('c')])

      expect(warn).toHaveBeenCalledTimes(1)
      const text = lineOf(warn.mock.calls[0]?.[0])
      expect(text).toContain('RedisDown')
      expect(text).not.toContain('secret')
      expect(text).not.toContain('10.0.0.9')
    })

    // Scenario: a rejection that is not an Error, on a second connection. Expected: its type is named.
    // Why: a handler must not assume what a command rejects with, and each connection reports its own.
    it('names the type of a rejection that is not an Error', async () => {
      const sub = subscriber()
      sub.unsubscribe.mockRejectedValue('plain text')
      installed(sub)

      await Promise.allSettled([sub.unsubscribe('a')])

      expect(lineOf(warn.mock.calls[0]?.[0])).toContain('(String)')
    })

    // Scenario: a rejection with no prototype, which has no constructor to name. Expected: the
    // warning still comes, naming a plain Error, and nothing is left unhandled. Why: the handler is
    // what keeps a rejection from ending the process, so it must not throw on what it is handed.
    it('names a rejection that has no constructor, and leaves nothing unhandled', async () => {
      const sub = subscriber()
      sub.subscribe.mockRejectedValue(Object.create(null))
      installed(sub)

      void sub.subscribe('a')
      await new Promise((resolve) => setImmediate(resolve))

      expect(lineOf(warn.mock.calls[0]?.[0])).toContain('(Error)')
    })

    // Scenario: a command that hands back no promise, as a mock can. Expected: it is called through
    // and its result returned. Why: the guard must not assume the shape of what it wraps.
    it('returns what a command returns when that is not a promise', () => {
      const sub = subscriber()
      sub.subscribe.mockReturnValue(7)
      installed(sub)

      expect(sub.subscribe('a')).toBe(7)
    })
  })
})
