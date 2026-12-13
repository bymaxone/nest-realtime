/**
 * @fileoverview Why the SSE hook says its stream is not open, and what a disabled hook leaves behind.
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

describe('useRealtimeSse, closeReason and enabled', () => {
  let instances: EventSourceMock[]
  let OriginalEventSource: typeof global.EventSource

  beforeEach(() => {
    jest.useFakeTimers()
    instances = []
    OriginalEventSource = global.EventSource
    setEventSource(
      class extends EventSourceMock {
        constructor(url: string, opts?: EventSourceInit) {
          super(url, opts)
          instances.push(this)
        }
      }
    )
  })

  afterEach(() => {
    setEventSource(OriginalEventSource)
    jest.useRealTimers()
  })

  const base: UseRealtimeSseOptions = { url: '/realtime/sse' }

  /** A mounted hook whose first stream has opened. */
  function open(options: Partial<UseRealtimeSseOptions> = {}) {
    const hook = renderHook((props: UseRealtimeSseOptions) => useRealtimeSse(props), {
      initialProps: { ...base, ...options }
    })
    act(() => {
      jest.advanceTimersByTime(0)
    })
    return hook
  }

  const latest = () => instances[instances.length - 1] as EventSourceMock

  const fail = () => {
    act(() => {
      emitError(latest())
    })
  }

  const reauthFailed = () => {
    act(() => {
      emitNamedEvent(latest(), 'connection:reauthentication-failed', {})
    })
  }

  // Scenario: the stream is open. Expected: there is nothing to report.
  it('reports none while the stream is open', () => {
    const { result } = open()

    expect(result.current.closeReason).toBe('none')
  })

  // Scenario: the connection fails, then the browser reopens it. Expected: error, then none.
  it('reports error after a failure and none once open again', () => {
    const { result } = open()
    const source = latest()

    fail()
    expect(result.current.closeReason).toBe('error')

    source.readyState = 0
    act(() => {
      emitNativeReconnect(source)
    })
    expect(result.current.closeReason).toBe('none')
  })

  // Scenario: the server says reauthentication failed, then the connection fails. Expected: that reason, and the
  // next failure of the same source without the event is a plain error.
  it('reports reauthentication_failed for the attempt the server said it on only', () => {
    const { result } = open()

    reauthFailed()
    expect(result.current.closeReason).toBe('none')
    fail()
    expect(result.current.closeReason).toBe('reauthentication_failed')

    fail()
    expect(result.current.closeReason).toBe('error')
  })

  // Scenario: the event arrives, and a new stream is opened before the connection fails. Expected: the new stream
  // does not inherit it.
  it('does not carry the server’s word over to a new stream', () => {
    const { result } = open()

    reauthFailed()
    act(() => {
      result.current.reconnect()
    })
    fail()

    expect(result.current.closeReason).toBe('error')
  })

  // Scenario: the event arrives, the browser reports the stream open again, and it fails later. Expected: error.
  it('forgets the server’s word once the stream reports open', () => {
    const { result } = open()
    const source = latest()

    reauthFailed()
    source.readyState = 0
    act(() => {
      emitNativeReconnect(source)
    })
    fail()

    expect(result.current.closeReason).toBe('error')
  })

  // Scenario: the attempt budget runs out on a failure that also carried the server's word. Expected: max_attempts.
  it('reports max_attempts over reauthentication_failed once it gives up', () => {
    const { result } = open({ maxAttempts: 1 })

    reauthFailed()
    fail()

    expect(result.current.closeReason).toBe('max_attempts')
    expect(jest.getTimerCount()).toBe(0)
  })

  // Scenario: `reconnect()` after giving up. Expected: none while the new stream connects.
  it('reports none on reconnect', () => {
    const { result } = open({ maxAttempts: 1 })
    fail()

    act(() => {
      result.current.reconnect()
    })

    expect(result.current.closeReason).toBe('none')
  })

  // Scenario: the url changes after a failure. Expected: the new stream starts with none and not connected.
  it('reports none and not connected for the stream of a new url', () => {
    const { result, rerender } = open({ maxAttempts: 1 })
    fail()

    rerender({ ...base, url: '/realtime/sse?ticket=2', maxAttempts: 1 })

    expect(result.current.closeReason).toBe('none')
    expect(result.current.connected).toBe(false)
  })

  // Scenario: an open hook is pointed at another url. Expected: not connected until that stream opens.
  it('is not connected between a change of url and the next open', () => {
    const { result, rerender } = open()
    const first = latest()
    first.readyState = 0
    act(() => {
      emitNativeReconnect(first)
    })
    expect(result.current.connected).toBe(true)

    rerender({ url: '/realtime/sse?ticket=2' })

    expect(result.current.connected).toBe(false)
  })

  // Scenario: `reconnect()` on an open stream. Expected: not connected until the new stream opens.
  it('is not connected between reconnect() and the next open', () => {
    const { result } = open()
    const first = latest()
    first.readyState = 0
    act(() => {
      emitNativeReconnect(first)
    })
    expect(result.current.connected).toBe(true)

    act(() => {
      result.current.reconnect()
    })

    expect(result.current.connected).toBe(false)
  })

  // Scenario: an open hook is disabled. Expected: the source is closed and nothing of it is left in the state.
  it('closes the stream and clears its state when disabled', () => {
    const { result, rerender } = open()
    const source = latest()
    source.readyState = 0
    act(() => {
      emitNativeReconnect(source)
    })
    fail()

    rerender({ ...base, enabled: false })

    expect(source.readyState).toBe(2)
    expect(result.current.connected).toBe(false)
    expect(result.current.closeReason).toBe('none')
    expect(result.current.error).toBeUndefined()
    expect(result.current.reconnectAttempts).toBe(0)
    expect(jest.getTimerCount()).toBe(0)
  })

  // Scenario: disabled after giving up, then enabled again. Expected: a new stream with a fresh attempt budget.
  it('starts over when enabled again', () => {
    const { result, rerender } = open({ maxAttempts: 2 })
    fail()
    fail()
    expect(result.current.closeReason).toBe('max_attempts')

    rerender({ ...base, maxAttempts: 2, enabled: false })
    rerender({ ...base, maxAttempts: 2 })
    fail()

    expect(instances).toHaveLength(2)
    expect(result.current.reconnectAttempts).toBe(1)
    expect(result.current.closeReason).toBe('error')
  })

  // Scenario: mounted disabled, then `reconnect()`. Expected: no stream is ever opened.
  it('opens nothing while disabled, reconnect included', () => {
    const { result } = open({ enabled: false })

    act(() => {
      result.current.reconnect()
    })

    expect(instances).toHaveLength(0)
    expect(result.current.connected).toBe(false)
    expect(result.current.closeReason).toBe('none')
  })
})
