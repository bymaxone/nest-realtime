/**
 * @fileoverview What the SSE hook forgets once a stream opens, is replaced or is unmounted: the last error and the retry
 * it had scheduled.
 * @layer react
 */
import { act, renderHook } from '@testing-library/react'
import { emitError, emitNativeReconnect, EventSourceMock } from '../../../test/setup/react-setup'
import { setEventSource } from '../../../test/support/event-source-global'
import { useRealtimeSse } from './use-realtime-sse'

describe('useRealtimeSse, what it forgets', () => {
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

  /** A mounted hook whose first stream opened and then failed, so a retry is scheduled. */
  function failed() {
    const hook = renderHook(() => useRealtimeSse({ url: '/realtime/sse' }))
    act(() => {
      jest.advanceTimersByTime(0)
    })
    const source = instances[0] as EventSourceMock
    act(() => {
      emitError(source)
    })
    return { ...hook, source }
  }

  // Scenario: the browser reopens the stream that failed. Expected: the error is gone.
  it('forgets the error once the stream is open again', () => {
    const { result, source } = failed()
    expect(result.current.error).toBeDefined()
    source.readyState = 0

    act(() => {
      emitNativeReconnect(source)
    })

    expect(result.current.error).toBeUndefined()
  })

  // Scenario: `reconnect()` is called while a retry is waiting. Expected: the retry is dropped, and only the new
  // stream's opening is pending.
  it('drops the scheduled retry when a new stream is opened', () => {
    const { result } = failed()

    act(() => {
      result.current.reconnect()
    })

    expect(jest.getTimerCount()).toBe(1)
  })

  // Scenario: the component unmounts while a retry is waiting. Expected: nothing is left scheduled.
  it('drops the scheduled retry on unmount', () => {
    const { unmount } = failed()

    unmount()

    expect(jest.getTimerCount()).toBe(0)
  })
})
