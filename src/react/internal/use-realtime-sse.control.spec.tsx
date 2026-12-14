/**
 * @fileoverview The reconnect control of the SSE hook: a url resolved per attempt, the decision
 * after a failure, and what becomes of a call that was overtaken.
 * @layer react
 */
import { act, renderHook } from '@testing-library/react'
import {
  emitError,
  emitNamedEvent,
  emitNativeReconnect,
  EventSourceMock
} from '../../../test/setup/react-setup'
import { setEventSource } from '../../../test/support/event-source-global'
import { useRealtimeSse, type UseRealtimeSseOptions } from './use-realtime-sse'
import type {
  RealtimeReconnectDecision,
  RealtimeReconnectDecisionContext,
  RealtimeResolveUrlContext
} from './sse-reconnect'

/** A promise and the two ends that settle it. */
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('useRealtimeSse, reconnect control', () => {
  let instances: EventSourceMock[]
  let OriginalEventSource: typeof global.EventSource

  beforeEach(() => {
    jest.useFakeTimers()
    // The longest delay of each backoff step, so that a test states when a retry is due.
    jest.spyOn(Math, 'random').mockReturnValue(0.999_999)
    instances = []
    OriginalEventSource = global.EventSource
    setEventSource(
      class extends EventSourceMock {
        constructor(url: string, opts?: EventSourceInit) {
          // The browser turns whatever it is given into a string: it throws for none of these.
          if (String(url).startsWith('http://bad host')) throw new SyntaxError(`Cannot open ${url}`)
          super(url, opts)
          instances.push(this)
        }
      }
    )
  })

  afterEach(() => {
    jest.restoreAllMocks()
    setEventSource(OriginalEventSource)
    jest.useRealTimers()
  })

  const base: UseRealtimeSseOptions = { url: '/realtime/sse', reconnectInitialMs: 1_000 }

  function mount(options: Partial<UseRealtimeSseOptions> = {}, strict = false) {
    return renderHook((props: UseRealtimeSseOptions) => useRealtimeSse(props), {
      initialProps: { ...base, ...options },
      reactStrictMode: strict
    })
  }

  const latest = () => instances[instances.length - 1] as EventSourceMock

  /** Let settled promises run their reactions. */
  const settle = async () => {
    await act(async () => {})
  }

  const advance = async (ms: number) => {
    await act(async () => {
      jest.advanceTimersByTime(ms)
    })
  }

  const fail = async (source = latest()) => {
    await act(async () => {
      emitError(source)
    })
  }

  const named = async (type: string, data: unknown, id = '') => {
    await act(async () => {
      emitNamedEvent(latest(), type, data, id)
    })
  }

  /** A `resolveUrl` that hands out one ticket per call and records what it was called with. */
  function tickets() {
    const calls: RealtimeResolveUrlContext[] = []
    const resolveUrl = jest.fn(async (context: RealtimeResolveUrlContext) => {
      calls.push(context)
      return `/realtime/sse?ticket=secret-${calls.length}`
    })
    return { calls, resolveUrl }
  }

  /** A `resolveUrl` whose every call is settled by hand. */
  function pending() {
    const calls: Array<
      RealtimeResolveUrlContext & { answer: ReturnType<typeof deferred<string>> }
    > = []
    const resolveUrl = jest.fn((context: RealtimeResolveUrlContext) => {
      const answer = deferred<string>()
      calls.push({ ...context, answer })
      return answer.promise
    })
    return { calls, resolveUrl }
  }

  /** An `onReconnectDecision` whose every call is answered by hand. */
  function decisions() {
    const calls: Array<
      RealtimeReconnectDecisionContext & {
        answer: ReturnType<typeof deferred<RealtimeReconnectDecision>>
      }
    > = []
    const onReconnectDecision = jest.fn((context: RealtimeReconnectDecisionContext) => {
      const answer = deferred<RealtimeReconnectDecision>()
      calls.push({ ...context, answer })
      return answer.promise
    })
    return { calls, onReconnectDecision }
  }

  describe('resolveUrl', () => {
    // Scenario: a ticket flow. Expected: a new url for every attempt, carrying the last event id.
    it('asks for a url before every attempt and keeps the replay position across them', async () => {
      const { calls, resolveUrl } = tickets()
      mount({ resolveUrl })
      await settle()

      expect(latest().url).toBe('/realtime/sse?ticket=secret-1')
      expect(calls[0]).toMatchObject({ attempt: 1, isReconnect: false })
      expect(calls[0]?.signal.aborted).toBe(false)

      await named('order.created', {}, 'ignored')
      await named('connection:established', { connectionId: 'c-1' }, 'e-7')
      await fail()
      await advance(2_000)

      expect(latest().url).toBe('/realtime/sse?ticket=secret-2&lastEventId=e-7')
      expect(calls[1]).toMatchObject({ attempt: 2, isReconnect: true })
    })

    // Scenario: the browser would restart a dropped source with the spent ticket. Expected: it is closed.
    it('closes the source on error, so the browser never reuses its url', async () => {
      const { resolveUrl } = tickets()
      const { result } = mount({ resolveUrl })
      await settle()
      const spent = latest()

      await fail()
      await act(async () => {
        emitNativeReconnect(spent)
      })

      expect(spent.readyState).toBe(2)
      expect(result.current.connected).toBe(false)
    })

    it('leaves the browser its own retry when neither option is set', async () => {
      mount()
      await advance(0)

      await fail()

      expect(latest().readyState).not.toBe(2)
    })

    it.each([
      ['rejects', (cause: Error) => () => Promise.reject<string>(cause)],
      [
        'throws',
        (cause: Error) => (): string => {
          throw cause
        }
      ]
    ])('counts a resolveUrl that %s as a failed attempt and retries', async (_name, make) => {
      const cause = new Error('ticket endpoint down')
      const failing: () => string | Promise<string> = make(cause)
      const resolveUrl = jest.fn(failing)
      const { result } = mount({ resolveUrl })
      await settle()

      expect(result.current.error?.message).toBe('SSE URL resolution failed')
      expect(result.current.error?.cause).toBe(cause)
      expect(result.current.reconnectAttempts).toBe(1)
      expect(result.current.closeReason).toBe('error')
      expect(instances).toHaveLength(0)

      await advance(2_000)
      expect(resolveUrl).toHaveBeenCalledTimes(2)
      expect(result.current.reconnectAttempts).toBe(2)
    })

    // Scenario: resolveUrl answers without a url. `EventSource` would take each as a relative url and
    // open a url relative to the page, or the page itself. Expected: a failed attempt and no stream.
    it.each([
      ['undefined', undefined],
      ['null', null],
      ['an empty string', ''],
      ['only white space', ' \n\t']
    ])(
      'counts an answer that is %s as a failed attempt and opens nothing',
      async (_name, answer) => {
        const calls: RealtimeResolveUrlContext[] = []
        const resolveUrl = jest
          .fn()
          .mockImplementation(async (context: RealtimeResolveUrlContext) => {
            calls.push(context)
            return answer
          })
        const { result } = mount({ resolveUrl })
        await settle()

        expect(instances).toHaveLength(0)
        expect(result.current.error?.message).toBe('SSE URL resolution failed')
        expect(result.current.error).not.toHaveProperty('cause')
        expect(result.current.reconnectAttempts).toBe(1)
        expect(result.current.closeReason).toBe('error')

        await advance(2_000)
        expect(calls[1]).toMatchObject({ attempt: 2, isReconnect: true })
      }
    )

    // Scenario: the resolved url cannot be opened, and the browser's error quotes it. Expected: the
    // ticket is in no error, no cause and no state.
    it('keeps a url the browser refuses out of the error and its cause chain', async () => {
      const resolveUrl = jest.fn(() => 'http://bad host/?ticket=secret-9')
      const { result } = mount({ resolveUrl })
      await settle()

      const chain: string[] = []
      for (let link: unknown = result.current.error; link instanceof Error; link = link.cause) {
        chain.push(link.message, link.stack ?? '')
      }
      expect(result.current.error?.message).toBe('SSE URL resolution failed')
      expect(result.current.error?.cause).toBeUndefined()
      expect(chain.join('\n')).not.toContain('secret-9')
      expect(JSON.stringify(result.current)).not.toContain('secret-9')
      expect(result.current.reconnectAttempts).toBe(1)
    })

    it('puts no resolved url in the state or the error of a failed stream', async () => {
      const { resolveUrl } = tickets()
      const { result } = mount({ resolveUrl })
      await settle()
      await named('order.created', { n: 1 })

      await fail()

      expect(result.current.error?.message).toBe('SSE connection error')
      expect(result.current.error?.cause).toBeUndefined()
      expect(JSON.stringify(result.current)).not.toContain('secret-')
    })

    // Scenario: reconnect() while a call hangs, and the old call answers last. Expected: the newest wins.
    it('discards the answer of an overtaken call and aborts its signal', async () => {
      const { calls, resolveUrl } = pending()
      const { result } = mount({ resolveUrl })
      await settle()

      await act(async () => result.current.reconnect())
      expect(calls[0]?.signal.aborted).toBe(true)
      expect(calls[1]?.signal.aborted).toBe(false)
      expect(calls[1]).toMatchObject({ attempt: 1, isReconnect: true })

      calls[1]?.answer.resolve('/new')
      await settle()
      calls[0]?.answer.resolve('/old')
      await settle()

      expect(instances.map((source) => source.url)).toEqual(['/new'])
      expect(latest().readyState).not.toBe(2)
    })

    it('discards the failure of an overtaken call', async () => {
      const { calls, resolveUrl } = pending()
      const { result } = mount({ resolveUrl })
      await settle()
      await act(async () => result.current.reconnect())

      calls[0]?.answer.reject(new Error('aborted'))
      await settle()

      expect(result.current.error).toBeUndefined()
      expect(result.current.reconnectAttempts).toBe(0)
      await advance(60_000)
      expect(resolveUrl).toHaveBeenCalledTimes(2)
    })

    it('opens nothing for an answer that comes after unmount', async () => {
      const { calls, resolveUrl } = pending()
      const { unmount } = mount({ resolveUrl })
      await settle()

      unmount()
      expect(calls[0]?.signal.aborted).toBe(true)
      calls[0]?.answer.resolve('/late')
      await settle()

      expect(instances).toHaveLength(0)
    })

    it('opens nothing once disabled, is not called while disabled, and starts afresh when enabled', async () => {
      const { calls, resolveUrl } = pending()
      const { rerender } = mount({ resolveUrl })
      await settle()

      rerender({ ...base, resolveUrl, enabled: false })
      expect(calls[0]?.signal.aborted).toBe(true)
      calls[0]?.answer.resolve('/late')
      await settle()
      await advance(60_000)
      expect(instances).toHaveLength(0)
      expect(resolveUrl).toHaveBeenCalledTimes(1)

      rerender({ ...base, resolveUrl, enabled: true })
      await settle()
      expect(calls[1]).toMatchObject({ attempt: 1, isReconnect: false })
    })

    it('drops the call of the old url, and calls the new one a first attempt', async () => {
      const { calls, resolveUrl } = pending()
      const { rerender } = mount({ resolveUrl })
      await settle()

      rerender({ ...base, url: '/other', resolveUrl })
      await settle()
      calls[0]?.answer.resolve('/a')
      await settle()

      expect(calls[0]?.signal.aborted).toBe(true)
      expect(instances).toHaveLength(0)
      expect(calls[1]).toMatchObject({ attempt: 1, isReconnect: false })
    })

    it('calls the attempt after an option change a reconnection when the url is the same', async () => {
      const { calls, resolveUrl } = pending()
      const { rerender } = mount({ resolveUrl })
      await settle()
      calls[0]?.answer.resolve('/a')
      await settle()

      rerender({ ...base, resolveUrl, eventNames: ['order.created'] })
      await settle()

      expect(calls[1]).toMatchObject({ isReconnect: true })
    })

    // Scenario: the old url already had a stream. Expected: the new url starts as a first attempt.
    it('calls the first attempt of a new url no reconnection after the old one had a stream', async () => {
      const { calls, resolveUrl } = tickets()
      const { rerender } = mount({ resolveUrl })
      await settle()
      expect(instances).toHaveLength(1)

      rerender({ ...base, url: '/other', resolveUrl })
      await settle()

      expect(calls[1]).toMatchObject({ attempt: 1, isReconnect: false })
    })

    // Scenario: resolving fails, so no source was created. Expected: the retry is a reconnection.
    it('calls the retry after a failed resolution a reconnection', async () => {
      const { calls, resolveUrl } = pending()
      mount({ resolveUrl })
      await settle()
      calls[0]?.answer.reject(new Error('no ticket'))
      await settle()

      await advance(2_000)

      expect(calls[1]).toMatchObject({ attempt: 2, isReconnect: true })
    })

    // Scenario: disabled and enabled again. Expected: what comes back is a first attempt.
    it('calls the first attempt after enabling again no reconnection', async () => {
      const { calls, resolveUrl } = tickets()
      const { rerender } = mount({ resolveUrl })
      await settle()

      rerender({ ...base, resolveUrl, enabled: false })
      await settle()
      rerender({ ...base, resolveUrl, enabled: true })
      await settle()

      expect(calls[1]).toMatchObject({ attempt: 1, isReconnect: false })
    })

    // Scenario: a stream opened from `url` alone, then resolveUrl is set. Expected: its first call
    // is a reconnection.
    it('counts a stream opened without resolveUrl as an attempt', async () => {
      const { calls, resolveUrl } = tickets()
      const { rerender } = mount()

      rerender({ ...base, resolveUrl, eventNames: ['order.created'] })
      await settle()

      expect(calls[0]).toMatchObject({ attempt: 1, isReconnect: true })
    })

    // Scenario: an option changes while the first call hangs. Expected: a call nobody answered is no
    // attempt, so the next one is still the first.
    it('does not count a call nobody answered', async () => {
      const { calls, resolveUrl } = pending()
      const { rerender } = mount({ resolveUrl })

      rerender({ ...base, resolveUrl, eventNames: ['order.created'] })

      expect(calls[1]).toMatchObject({ attempt: 1, isReconnect: false })
    })

    // Scenario: the url changes and changes back before the other one is answered. Expected: each
    // change of url starts over.
    it('calls the attempt after a detour to another url no reconnection', async () => {
      const { calls, resolveUrl } = pending()
      const { rerender } = mount({ resolveUrl })
      await act(async () => {
        calls[0]?.answer.resolve('/realtime/sse?ticket=a')
      })

      rerender({ ...base, url: '/other', resolveUrl })
      rerender({ ...base, resolveUrl })

      expect(calls[2]).toMatchObject({ attempt: 1, isReconnect: false })
    })

    // Scenario: React runs the effects twice on mount. Expected: the attempt that opens is the first.
    it('calls the first attempt that reaches a source no reconnection under StrictMode', async () => {
      const { calls, resolveUrl } = pending()
      mount({ resolveUrl }, true)
      await settle()

      expect(calls).toHaveLength(2)
      const last = calls[calls.length - 1]
      calls.forEach((call, index) => call.answer.resolve(`/call-${index}`))
      await settle()

      expect(last).toMatchObject({ attempt: 1, isReconnect: false })
      expect(calls.slice(0, -1).every((call) => call.signal.aborted)).toBe(true)
      expect(instances.map((source) => source.url)).toEqual([`/call-${calls.length - 1}`])
    })

    // Scenario: inline functions, a new identity on every render. Expected: no reopen, latest one used.
    it('does not reopen on a new function identity, and calls the latest one', async () => {
      const first = jest.fn(() => '/first')
      const second = jest.fn(() => '/second')
      const { rerender } = mount({ resolveUrl: first })
      await settle()

      rerender({ ...base, resolveUrl: second })
      await settle()
      expect(instances).toHaveLength(1)

      await fail()
      await advance(2_000)
      expect(latest().url).toBe('/second')
    })
  })

  describe('onReconnectDecision', () => {
    // Scenario: the host refreshes its session before answering. Expected: no retry until it does.
    it('arms no retry until the decision answers retry', async () => {
      const { calls, onReconnectDecision } = decisions()
      mount({ onReconnectDecision })
      await advance(0)
      const first = latest()

      await fail()
      await advance(60_000)

      expect(first.readyState).toBe(2)
      expect(instances).toHaveLength(1)
      expect(calls[0]).toMatchObject({ attempt: 2, lastEventName: null })

      calls[0]?.answer.resolve('retry')
      await settle()
      await advance(1_999)
      expect(instances).toHaveLength(1)
      await advance(1)
      expect(instances).toHaveLength(2)
    })

    it('stops for good on stop, until reconnect() is called', async () => {
      const onReconnectDecision = jest.fn(() => 'stop' as const)
      const { result } = mount({ onReconnectDecision })
      await advance(0)

      await fail()
      await advance(60_000)

      expect(result.current.closeReason).toBe('stopped')
      expect(instances).toHaveLength(1)

      await act(async () => result.current.reconnect())
      expect(result.current.closeReason).toBe('none')
      expect(instances).toHaveLength(2)
    })

    it.each([
      ['rejects', () => Promise.reject<RealtimeReconnectDecision>(new Error('no'))],
      [
        'throws',
        (): RealtimeReconnectDecision => {
          throw new Error('no')
        }
      ]
    ])('treats a decision that %s as retry', async (_name, onReconnectDecision) => {
      const { result } = mount({ onReconnectDecision })
      await advance(0)

      await fail()
      await advance(2_000)

      expect(instances).toHaveLength(2)
      expect(result.current.closeReason).toBe('error')
    })

    it.each([
      ['retry', 'retry' as const],
      ['stop', 'stop' as const]
    ])('ignores a late %s that reconnect() overtook', async (_name, answer) => {
      const { calls, onReconnectDecision } = decisions()
      const { result } = mount({ onReconnectDecision })
      await advance(0)
      await fail()

      await act(async () => result.current.reconnect())
      await advance(0)
      expect(calls[0]?.signal.aborted).toBe(true)

      calls[0]?.answer.resolve(answer)
      await settle()
      await advance(60_000)

      expect(instances).toHaveLength(2)
      expect(result.current.connected).toBe(true)
      expect(result.current.closeReason).toBe('none')
    })

    it('arms nothing for a rejection that comes after unmount', async () => {
      const { calls, onReconnectDecision } = decisions()
      const { unmount } = mount({ onReconnectDecision })
      await advance(0)
      await fail()

      unmount()
      expect(calls[0]?.signal.aborted).toBe(true)
      calls[0]?.answer.reject(new Error('late'))
      await settle()
      await advance(60_000)

      expect(instances).toHaveLength(1)
    })

    it('is not asked once maxAttempts is reached, and max_attempts wins over the reauth notice', async () => {
      const onReconnectDecision = jest.fn(() => 'retry' as const)
      const { result } = mount({ onReconnectDecision, maxAttempts: 1 })
      await advance(0)
      await named('connection:established', { connectionId: 'c-1' })
      await named('connection:reauthentication-failed', { connectionId: 'c-1' })

      await fail()

      expect(onReconnectDecision).not.toHaveBeenCalled()
      expect(result.current.closeReason).toBe('max_attempts')
    })

    it('reports the reauth notice to the decision while it is pending', async () => {
      const { calls, onReconnectDecision } = decisions()
      const { result } = mount({ onReconnectDecision })
      await advance(0)
      await named('connection:established', { connectionId: 'c-1' })
      await named('connection:reauthentication-failed', { connectionId: 'c-1' })

      await fail()

      expect(calls[0]?.lastEventName).toBe('connection:reauthentication-failed')
      expect(result.current.closeReason).toBe('reauthentication_failed')
    })

    it.each([
      ['a sibling connection', 'c-2', 'room:joined'],
      ['this connection', 'c-1', 'connection:reauthentication-failed']
    ])('names the last event when the notice is for %s', async (_name, connectionId, expected) => {
      const { calls, onReconnectDecision } = decisions()
      mount({ onReconnectDecision })
      await advance(0)
      await named('connection:established', { connectionId: 'c-1' })
      await named('room:joined', {})
      await named('connection:reauthentication-failed', { connectionId })

      await fail()

      expect(calls[0]?.lastEventName).toBe(expected)
    })

    // Scenario: the decision is set while the browser is restarting the source. Expected: the name
    // seen by the failed attempt before is not the one of this attempt.
    it('drops the event name once an attempt the browser retries has failed', async () => {
      const onReconnectDecision = jest.fn(
        (_context: RealtimeReconnectDecisionContext) => 'stop' as const
      )
      const { rerender } = mount({ eventNames: ['order.created'] })
      await settle()
      await named('order.created', {})
      await fail()

      rerender({ ...base, eventNames: ['order.created'], onReconnectDecision })
      await fail()

      expect(onReconnectDecision.mock.calls[0]?.[0].lastEventName).toBeNull()
    })

    // Scenario: a named event, then reconnect(). Expected: the new stream has seen no event.
    it('keeps no event name from the stream reconnect() replaced', async () => {
      const onReconnectDecision = jest.fn(
        (_context: RealtimeReconnectDecisionContext) => 'stop' as const
      )
      const { result } = mount({ eventNames: ['order.created'], onReconnectDecision })
      await settle()
      await named('order.created', {})

      await act(async () => {
        result.current.reconnect()
      })
      await fail()

      expect(onReconnectDecision.mock.calls[0]?.[0].lastEventName).toBeNull()
    })

    it('keeps no event name from an unnamed message or from the attempt before', async () => {
      const { calls, onReconnectDecision } = decisions()
      mount({ onReconnectDecision })
      await advance(0)
      await named('room:joined', {})
      await fail()
      calls[0]?.answer.resolve('retry')
      await settle()
      // The retry is due at 2000 ms, and the double opens one tick later.
      await advance(2_001)

      await act(async () => {
        latest().onmessage?.(new MessageEvent('message', { data: '{}' }))
      })
      await fail()

      expect(calls[1]?.lastEventName).toBeNull()
      expect(calls[1]?.attempt).toBe(2)
    })

    it('counts the attempt the decision is about from the last open', async () => {
      const { calls, onReconnectDecision } = decisions()
      mount({ onReconnectDecision, reconnectInitialMs: 10 })
      await fail()
      calls[0]?.answer.resolve('retry')
      await settle()
      await advance(20)
      await fail()

      expect(calls.map((call) => call.attempt)).toEqual([2, 3])
    })
  })
})
