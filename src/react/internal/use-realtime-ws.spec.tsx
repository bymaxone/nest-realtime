/**
 * Tests for the WebSocket branch hook `useRealtimeWs`.
 * @layer react
 *
 * `socket.io-client` is mocked with a fake `io`, so tests trigger the socket's events themselves.
 * `io` is called with the url and `withCredentials: true`; `connected` is true after the `connect` event.
 * An `onAny` event sets `lastEvent`, and the events array is capped at 100.
 * `emit` reaches the socket, and unmount calls `socket.disconnect()`.
 * `reconnect()` disconnects the previous socket once. `io` is not called while `enabled` is false.
 * An empty `auth` object is omitted, and an equal inline `auth` object does not reopen the socket.
 */
import { act, renderHook, waitFor } from '@testing-library/react'
import { useRealtimeWs } from './use-realtime-ws'

// ---- socket.io-client mock -----------------------------------------------

/** Handlers registered via socket.on(). */
const socketHandlers = new Map<string, Array<(...args: unknown[]) => void>>()
/** Handler registered via socket.onAny(). */
let anyHandler: ((event: string, payload: unknown) => void) | undefined = undefined

const mockSocket = {
  id: 'own-socket',
  on: (event: string, h: (...args: unknown[]) => void) => {
    const existing = socketHandlers.get(event)
    if (existing) existing.push(h)
    else socketHandlers.set(event, [h])
  },
  onAny: (h: (event: string, payload: unknown) => void) => {
    anyHandler = h
  },
  emit: jest.fn<void, [string, unknown]>(),
  removeAllListeners: jest.fn<void, []>(),
  disconnect: jest.fn<void, []>()
}

// Typed with its parameters so tests can assert on the handshake options socket.io
// was actually given, including asserting that a key is absent.
const mockIo = jest.fn((_url?: string, _options?: Record<string, unknown>) => mockSocket)

jest.mock('socket.io-client', () => ({ io: mockIo }))

/** A self-contained fake socket — used to distinguish individual connections. */
function makeFreshSocket() {
  return {
    id: 'fresh-socket',
    on: jest.fn<void, [string, (...args: unknown[]) => void]>(),
    onAny: jest.fn<void, [(event: string, payload: unknown) => void]>(),
    emit: jest.fn<void, [string, unknown]>(),
    removeAllListeners: jest.fn<void, []>(),
    disconnect: jest.fn<void, []>()
  }
}

// Helpers to trigger events on the fake socket.
function trigger(event: string, ...args: unknown[]): void {
  socketHandlers.get(event)?.forEach((h) => h(...args))
}
function triggerAny(event: string, payload: unknown): void {
  anyHandler?.(event, payload)
}

// --------------------------------------------------------------------------

beforeEach(() => {
  socketHandlers.clear()
  anyHandler = undefined
  mockSocket.emit.mockReset()
  mockSocket.removeAllListeners.mockReset()
  mockSocket.disconnect.mockReset()
  mockIo.mockReset()
  mockIo.mockReturnValue(mockSocket)
})

describe('useRealtimeWs', () => {
  it('calls io(url, options) after mount', async () => {
    // The hook loads socket.io-client lazily; io() is called once per mount.
    renderHook(() => useRealtimeWs({ url: 'ws://localhost' }))
    await waitFor(() => expect(mockIo).toHaveBeenCalledTimes(1))
    expect(mockIo).toHaveBeenCalledWith(
      'ws://localhost',
      expect.objectContaining({ withCredentials: true })
    )
  })

  it('sets connected true on connect and false on disconnect', async () => {
    // The lifecycle events track the socket state correctly.
    const { result } = renderHook(() => useRealtimeWs({ url: 'ws://localhost' }))
    await waitFor(() => expect(mockIo).toHaveBeenCalledTimes(1))
    act(() => trigger('connect'))
    expect(result.current.connected).toBe(true)
    act(() => trigger('disconnect'))
    expect(result.current.connected).toBe(false)
  })

  it('is not connected on any render before the socket connects', async () => {
    // A first render that says connected would tell the application a stream is up before one exists.
    const rendered: boolean[] = []
    renderHook(() => {
      const state = useRealtimeWs({ url: 'ws://localhost' })
      rendered.push(state.connected)
      return state
    })
    await waitFor(() => expect(mockIo).toHaveBeenCalledTimes(1))
    expect(rendered).not.toContain(true)
  })

  it('accumulates events via onAny and updates lastEvent', async () => {
    // Events fired through onAny are appended to the accumulated array.
    const { result } = renderHook(() => useRealtimeWs({ url: 'ws://localhost' }))
    await waitFor(() => expect(mockIo).toHaveBeenCalledTimes(1))
    act(() => trigger('connect'))
    act(() => triggerAny('invoice.paid', { id: 'inv_1' }))
    expect(result.current.events).toHaveLength(1)
    expect(result.current.lastEvent?.type).toBe('invoice.paid')
    expect(result.current.lastEvent?.data).toEqual({ id: 'inv_1' })
  })

  it('forwards emit(event, data) to the underlying socket', async () => {
    // Full-duplex emit must delegate to socket.emit.
    const { result } = renderHook(() => useRealtimeWs({ url: 'ws://localhost' }))
    await waitFor(() => expect(mockIo).toHaveBeenCalledTimes(1))
    act(() => trigger('connect'))
    act(() => result.current.emit('chat', { text: 'hello' }))
    expect(mockSocket.emit).toHaveBeenCalledWith('chat', { text: 'hello' })
  })

  it('sets error state when the error event fires with an Error instance', async () => {
    // Connection errors must surface via the error property.
    const { result } = renderHook(() => useRealtimeWs({ url: 'ws://localhost' }))
    await waitFor(() => expect(mockIo).toHaveBeenCalledTimes(1))
    expect(socketHandlers.get('error')).toHaveLength(1)
    act(() => trigger('error', new Error('socket failure')))
    expect(result.current.error).toBeInstanceOf(Error)
    expect(result.current.error?.message).toBe('socket failure')
  })

  it('wraps non-Error values in an Error when the error event fires', async () => {
    // Non-Error thrown values must be wrapped so the error property is always an Error.
    const { result } = renderHook(() => useRealtimeWs({ url: 'ws://localhost' }))
    await waitFor(() => expect(mockIo).toHaveBeenCalledTimes(1))
    expect(socketHandlers.get('error')).toHaveLength(1)
    act(() => trigger('error', 'string error'))
    expect(result.current.error).toBeInstanceOf(Error)
    expect(result.current.error?.message).toBe('string error')
  })

  it('sets error to the connect_error of a refused handshake, and clears it on connect', async () => {
    // Socket.IO reports a failed or refused handshake as `connect_error`, never as `error`; `data.code` must survive.
    const refusal = Object.assign(new Error('refused'), {
      data: { code: 'REALTIME_UNAUTHENTICATED' }
    })
    const { result } = renderHook(() => useRealtimeWs({ url: 'ws://localhost' }))
    await waitFor(() => expect(mockIo).toHaveBeenCalledTimes(1))
    act(() => trigger('connect_error', refusal))
    expect(result.current.error).toBe(refusal)
    expect(result.current.connected).toBe(false)
    act(() => trigger('connect'))
    expect(result.current.error).toBeUndefined()
  })

  it('calls socket.disconnect() when the component unmounts', async () => {
    // Cleanup must disconnect the socket to prevent memory / connection leaks.
    const { unmount } = renderHook(() => useRealtimeWs({ url: 'ws://localhost' }))
    await waitFor(() => expect(mockIo).toHaveBeenCalledTimes(1))
    act(() => trigger('connect'))
    unmount()
    expect(mockSocket.disconnect).toHaveBeenCalledTimes(1)
  })

  it('passes auth credentials through to io() options', async () => {
    // Auth must reach the socket.io-client handshake options unchanged.
    renderHook(() => useRealtimeWs({ url: 'ws://localhost', auth: { ticket: 'xyz' } }))
    await waitFor(() => expect(mockIo).toHaveBeenCalledTimes(1))
    expect(mockIo).toHaveBeenCalledWith(
      'ws://localhost',
      expect.objectContaining({ auth: { ticket: 'xyz' } })
    )
  })

  it('does nothing when enabled is false', async () => {
    // A disabled hook must not call io() or alter any state.
    const { result } = renderHook(() => useRealtimeWs({ url: 'ws://localhost', enabled: false }))
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10))
    })
    expect(mockIo).not.toHaveBeenCalled()
    expect(result.current.connected).toBe(false)
  })

  it('clears error state on successful connect after a previous error', async () => {
    // After reconnect, a successful connect must clear the error field.
    const { result } = renderHook(() => useRealtimeWs({ url: 'ws://localhost' }))
    await waitFor(() => expect(mockIo).toHaveBeenCalledTimes(1))
    expect(socketHandlers.get('error')).toHaveLength(1)
    act(() => trigger('error', new Error('temporary')))
    expect(result.current.error).toBeDefined()
    act(() => trigger('connect'))
    expect(result.current.error).toBeUndefined()
  })

  it('caps the events array at 100 entries', async () => {
    // Pushing more than 100 events keeps only the last 100 (slice(-100)).
    const { result } = renderHook(() => useRealtimeWs({ url: 'ws://localhost' }))
    await waitFor(() => expect(mockIo).toHaveBeenCalledTimes(1))
    act(() => {
      for (let i = 0; i < 110; i++) {
        triggerAny(`event-${i}`, { i })
      }
    })
    expect(result.current.events).toHaveLength(100)
  })

  it('sets error when io() throws an Error instance during connect', async () => {
    // If io() throws synchronously the catch block must surface an Error-typed error.
    mockIo.mockImplementationOnce(() => {
      throw new Error('io() constructor failed')
    })
    const { result } = renderHook(() => useRealtimeWs({ url: 'ws://localhost' }))
    await waitFor(() => expect(result.current.error).toBeDefined())
    expect(result.current.error).toBeInstanceOf(Error)
    expect(result.current.error?.message).toBe('io() constructor failed')
  })

  it('wraps a non-Error throw in the catch block into a new Error', async () => {
    // When io() throws a non-Error value the catch must wrap it in new Error(String(e)).
    // Using `unknown` avoids triggering the only-throw-error lint rule.
    const nonErrorValue: unknown = 'string failure'
    mockIo.mockImplementationOnce(() => {
      throw nonErrorValue
    })
    const { result } = renderHook(() => useRealtimeWs({ url: 'ws://localhost' }))
    await waitFor(() => expect(result.current.error).toBeDefined())
    expect(result.current.error).toBeInstanceOf(Error)
    expect(result.current.error?.message).toBe('string failure')
  })

  it('reconnect() re-establishes the socket connection', async () => {
    // Calling reconnect() must invoke io() a second time, opening a fresh socket.
    const { result } = renderHook(() => useRealtimeWs({ url: 'ws://localhost' }))
    await waitFor(() => expect(mockIo).toHaveBeenCalledTimes(1))
    act(() => {
      result.current.reconnect()
    })
    await waitFor(() => expect(mockIo).toHaveBeenCalledTimes(2))
  })

  it('disconnects and unlistens the previous socket before reconnect (no leak)', async () => {
    // reconnect() must tear down the old socket (removeAllListeners + disconnect) before
    // creating a new one, so exactly one live socket remains and the old one cannot
    // keep mutating state via stale listeners.
    const socketA = makeFreshSocket()
    const socketB = makeFreshSocket()
    mockIo.mockReturnValueOnce(socketA).mockReturnValueOnce(socketB)

    const { result } = renderHook(() => useRealtimeWs({ url: 'ws://localhost' }))
    await waitFor(() => expect(mockIo).toHaveBeenCalledTimes(1))

    act(() => {
      result.current.reconnect()
    })
    await waitFor(() => expect(mockIo).toHaveBeenCalledTimes(2))

    // Old socket torn down exactly once; the new socket stays live.
    expect(socketA.removeAllListeners).toHaveBeenCalledTimes(1)
    expect(socketA.disconnect).toHaveBeenCalledTimes(1)
    expect(socketB.disconnect).not.toHaveBeenCalled()
  })

  it('does not disconnect anything on the very first connect (no prior socket)', async () => {
    // The dispose-before-connect guard must skip teardown when no socket exists yet.
    const socketA = makeFreshSocket()
    mockIo.mockReturnValueOnce(socketA)
    renderHook(() => useRealtimeWs({ url: 'ws://localhost' }))
    await waitFor(() => expect(mockIo).toHaveBeenCalledTimes(1))
    expect(socketA.disconnect).not.toHaveBeenCalled()
    expect(socketA.removeAllListeners).not.toHaveBeenCalled()
  })

  it('does not call io() when reconnect() is invoked while disabled', async () => {
    // The enabled guard inside connect() must prevent io() even when triggered via reconnect().
    const { result } = renderHook(() => useRealtimeWs({ url: 'ws://localhost', enabled: false }))
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10))
    })
    const callsBefore = mockIo.mock.calls.length
    // io() is reached only after the dynamic import resolves, so let that happen before asserting.
    await act(async () => {
      result.current.reconnect()
      await new Promise((r) => setTimeout(r, 10))
    })
    expect(mockIo.mock.calls.length).toBe(callsBefore)
  })

  it('forwards the ticket and token as the handshake auth', async () => {
    // The credentials must reach socket.io-client whichever of the two is supplied.
    renderHook(() => useRealtimeWs({ url: 'ws://localhost', auth: { token: 't-1' } }))
    await waitFor(() => expect(mockIo).toHaveBeenCalledTimes(1))
    expect(mockIo).toHaveBeenCalledWith(
      'ws://localhost',
      expect.objectContaining({ auth: { token: 't-1' } })
    )
  })

  it('omits auth entirely when no credential is supplied', async () => {
    // An empty auth object would make socket.io send a credential-shaped blank.
    renderHook(() => useRealtimeWs({ url: 'ws://localhost', auth: {} }))
    await waitFor(() => expect(mockIo).toHaveBeenCalledTimes(1))
    expect(mockIo.mock.calls[0]?.[1]).not.toHaveProperty('auth')
  })

  it('does not reopen the socket when re-rendered with an equal inline auth object', async () => {
    // Regression: keying connect() on the `auth` object identity meant a caller
    // writing `auth={{ token }}` inline rebuilt it every render, so the effect tore
    // the socket down and reopened it in a loop that never settled.
    const { rerender } = renderHook(
      ({ token }: { token: string }) => useRealtimeWs({ url: 'ws://localhost', auth: { token } }),
      { initialProps: { token: 't-1' } }
    )
    await waitFor(() => expect(mockIo).toHaveBeenCalledTimes(1))

    rerender({ token: 't-1' })
    rerender({ token: 't-1' })
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10))
    })

    expect(mockIo).toHaveBeenCalledTimes(1)
  })

  it('reopens the socket when the credential value actually changes', async () => {
    // A genuinely new token must reach the server, so the socket has to be replaced.
    const { rerender } = renderHook(
      ({ token }: { token: string }) => useRealtimeWs({ url: 'ws://localhost', auth: { token } }),
      { initialProps: { token: 't-1' } }
    )
    await waitFor(() => expect(mockIo).toHaveBeenCalledTimes(1))

    rerender({ token: 't-2' })
    await waitFor(() => expect(mockIo).toHaveBeenCalledTimes(2))

    expect(mockIo).toHaveBeenLastCalledWith(
      'ws://localhost',
      expect.objectContaining({ auth: { token: 't-2' } })
    )
  })
})

describe('useRealtimeWs — enabled, defaults and reconnect', () => {
  it('opens the socket when enabled is explicitly true', async () => {
    // `enabled: true` is what the universal hook passes on the WebSocket branch.
    renderHook(() => useRealtimeWs({ url: 'ws://localhost', enabled: true }))
    await waitFor(() => expect(mockIo).toHaveBeenCalledTimes(1))
  })

  it('never opens a socket while disabled, even when reconnect() is called', async () => {
    // Both the mount effect and connect() must honour `enabled: false`.
    const { result } = renderHook(() => useRealtimeWs({ url: 'ws://localhost', enabled: false }))
    await act(async () => {
      result.current.reconnect()
      await new Promise((r) => setTimeout(r, 10))
    })
    expect(mockIo).not.toHaveBeenCalled()
  })

  // Scenario: websocketOnly true, false and unset. Expected: `transports` is passed as ['websocket'] only for true, so a
  // default client keeps socket.io-client's own order.
  it.each([
    [true, ['websocket']],
    [false, undefined],
    [undefined, undefined]
  ])('passes transports for websocketOnly %p', async (websocketOnly, transports) => {
    renderHook(() =>
      useRealtimeWs({ url: 'wss://x', ...(websocketOnly !== undefined ? { websocketOnly } : {}) })
    )
    await waitFor(() => expect(mockIo).toHaveBeenCalledTimes(1))
    expect(mockIo.mock.calls[0]?.[1]?.transports).toEqual(transports)
    expect('transports' in (mockIo.mock.calls[0]?.[1] ?? {})).toBe(transports !== undefined)
  })

  it('reconnects when websocketOnly changes', async () => {
    const { rerender } = renderHook(
      ({ websocketOnly }: { websocketOnly: boolean }) =>
        useRealtimeWs({ url: 'wss://x', websocketOnly }),
      { initialProps: { websocketOnly: false } }
    )
    await waitFor(() => expect(mockIo).toHaveBeenCalledTimes(1))
    rerender({ websocketOnly: true })
    await waitFor(() => expect(mockIo).toHaveBeenCalledTimes(2))
    expect(mockIo.mock.calls[1]?.[1]?.transports).toEqual(['websocket'])
  })

  it('uses /socket.io as the path when none is given', async () => {
    renderHook(() => useRealtimeWs({ url: 'ws://localhost' }))
    await waitFor(() => expect(mockIo).toHaveBeenCalledTimes(1))
    expect(mockIo.mock.calls[0]?.[1]).toEqual(expect.objectContaining({ path: '/socket.io' }))
  })

  it('reports disconnected as soon as a reconnect starts, until the new socket connects', async () => {
    // Between tearing the old socket down and the new one connecting there is no connection.
    const { result } = renderHook(() => useRealtimeWs({ url: 'ws://localhost' }))
    await waitFor(() => expect(mockIo).toHaveBeenCalledTimes(1))
    act(() => trigger('connect'))
    expect(result.current.connected).toBe(true)

    act(() => {
      result.current.reconnect()
    })
    expect(result.current.connected).toBe(false)
    await waitFor(() => expect(mockIo).toHaveBeenCalledTimes(2))
  })

  it('reconnects with the options of the latest render, not those of the first', async () => {
    // A reconnect() bound to the first render would reopen the old URL.
    const { result, rerender } = renderHook(({ url }: { url: string }) => useRealtimeWs({ url }), {
      initialProps: { url: 'ws://a.example' }
    })
    await waitFor(() => expect(mockIo).toHaveBeenCalledTimes(1))
    rerender({ url: 'ws://b.example' })
    await waitFor(() => expect(mockIo).toHaveBeenCalledTimes(2))

    await act(async () => {
      result.current.reconnect()
      await new Promise((r) => setTimeout(r, 10))
    })

    expect(mockIo.mock.calls[mockIo.mock.calls.length - 1]?.[0]).toBe('ws://b.example')
  })
})

describe('useRealtimeWs — closeReason', () => {
  const NOTICE = 'connection:reauthentication-failed'

  /** Render the hook and report its socket as connected. */
  async function connectedHook() {
    const rendered = renderHook(
      (props: { url: string; enabled: boolean }) => useRealtimeWs(props),
      { initialProps: { url: 'ws://localhost', enabled: true } }
    )
    await waitFor(() => expect(mockIo).toHaveBeenCalledTimes(1))
    act(() => trigger('connect'))
    return rendered
  }

  // Scenario: the server says this socket failed reauthentication, then drops it. Expected: nothing while still
  // connected, and the refusal as the reason of the drop.
  it('reports reauthentication_failed when the notice names its own socket', async () => {
    const { result } = await connectedHook()
    act(() => trigger(NOTICE, { connectionId: 'own-socket' }))
    expect(result.current.closeReason).toBe('none')
    act(() => trigger('disconnect'))
    expect(result.current.closeReason).toBe('reauthentication_failed')
  })

  // Scenario: the notice reaches every connection of the user. Expected: one that names another connection, names
  // none or has no body leaves this drop as a plain error.
  it.each([
    ['another connection', { connectionId: 'other-socket' }],
    ['no connection', { reason: 'x' }],
    ['no body', undefined],
    ['a null body', null]
  ])('ignores a notice that carries %s', async (_case, payload) => {
    const { result } = await connectedHook()
    act(() => trigger(NOTICE, payload))
    act(() => trigger('disconnect'))
    expect(result.current.closeReason).toBe('error')
  })

  // Scenario: a drop on a socket that never got a notice and never reported a connection. Expected: a plain error, as
  // nothing said that reauthentication failed.
  it('reports error for a drop that no notice preceded', async () => {
    const { result } = renderHook(() => useRealtimeWs({ url: 'ws://localhost' }))
    await waitFor(() => expect(mockIo).toHaveBeenCalledTimes(1))
    act(() => trigger('disconnect'))
    expect(result.current.closeReason).toBe('error')
  })

  // Scenario: the handshake is refused or cannot be made. Expected: error.
  it('reports error on connect_error', async () => {
    const { result } = await connectedHook()
    act(() => trigger('connect_error', new Error('refused')))
    expect(result.current.closeReason).toBe('error')
  })

  // Scenario: a server `error` event on an open socket. Expected: it is not a close.
  it('keeps none on an error event, which drops nothing', async () => {
    const { result } = await connectedHook()
    act(() => trigger('error', new Error('bad frame')))
    expect(result.current.closeReason).toBe('none')
  })

  // Scenario: socket.io reconnects after a refusal. Expected: the reason clears, and the refusal is not carried
  // into the next drop.
  it('forgets the refusal once the socket connects again', async () => {
    const { result } = await connectedHook()
    act(() => trigger(NOTICE, { connectionId: 'own-socket' }))
    act(() => trigger('disconnect'))
    act(() => trigger('connect'))
    expect(result.current.closeReason).toBe('none')
    act(() => trigger('disconnect'))
    expect(result.current.closeReason).toBe('error')
  })

  // Scenario: the application turns the hook off after a drop. Expected: nothing to report.
  it('reports none once disabled', async () => {
    const { result, rerender } = await connectedHook()
    act(() => trigger('disconnect'))
    rerender({ url: 'ws://localhost', enabled: false })
    expect(result.current.closeReason).toBe('none')
  })

  // Scenario: the application asks for a new socket after a drop. Expected: nothing to report while it opens.
  it('reports none while reconnect() opens a new socket', async () => {
    const { result } = await connectedHook()
    act(() => trigger('disconnect'))
    await act(async () => result.current.reconnect())
    expect(result.current.closeReason).toBe('none')
  })

  // Scenario: socket.io-client cannot open a socket at all. Expected: error.
  it('reports error when the socket cannot be opened', async () => {
    mockIo.mockImplementationOnce(() => {
      throw new Error('no socket')
    })
    const { result } = renderHook(() => useRealtimeWs({ url: 'ws://localhost' }))
    await waitFor(() => expect(result.current.closeReason).toBe('error'))
  })
})
