/**
 * Tests for the universal hook `useRealtime`.
 * @layer react
 *
 * Both internal hooks are mocked, so no EventSource or socket.io-client is involved.
 * A relative path url selects the `sse` transport and a `ws://` url selects `websocket`.
 * `transport: 'sse'` overrides a `ws://` url, and `transport: 'websocket'` overrides an `http://` url.
 * `transport: 'auto'` on a `ws://` url still selects `websocket`.
 * `emit` is undefined on the SSE branch.
 * `withCredentials` is forwarded to the SSE hook, and is absent from its options when unset.
 */
// Mock both internal hooks BEFORE any imports that load the module under test.
jest.mock('../internal/use-realtime-sse', () => ({
  useRealtimeSse: jest.fn(() => ({
    connected: false,
    events: [],
    lastEvent: undefined,
    error: undefined,
    reconnect: jest.fn()
  }))
}))

jest.mock('../internal/use-realtime-ws', () => ({
  useRealtimeWs: jest.fn(() => ({
    connected: false,
    events: [],
    lastEvent: undefined,
    error: undefined,
    closeReason: 'none',
    emit: jest.fn(),
    reconnect: jest.fn()
  }))
}))

import { renderHook } from '@testing-library/react'
import { useRealtimeSse } from '../internal/use-realtime-sse'
import { useRealtimeWs } from '../internal/use-realtime-ws'
import { useRealtime } from './use-realtime'

const mockSse = useRealtimeSse as jest.MockedFunction<typeof useRealtimeSse>
const mockWs = useRealtimeWs as jest.MockedFunction<typeof useRealtimeWs>

beforeEach(() => {
  mockSse.mockClear()
  mockWs.mockClear()
})

describe('useRealtime — transport detection', () => {
  it('selects SSE for a relative path URL', () => {
    // A path starting with "/" has no scheme so SSE is chosen.
    const { result } = renderHook(() => useRealtime({ url: '/realtime/sse' }))
    expect(result.current.transport).toBe('sse')
    expect(mockSse).toHaveBeenCalledWith(expect.objectContaining({ enabled: true }))
    expect(mockWs).toHaveBeenCalledWith(expect.objectContaining({ enabled: false }))
  })

  it('selects SSE for an http:// URL', () => {
    // http:// is a server-sent-events endpoint, not a websocket.
    const { result } = renderHook(() => useRealtime({ url: 'http://localhost/sse' }))
    expect(result.current.transport).toBe('sse')
    expect(mockSse).toHaveBeenCalledWith(expect.objectContaining({ enabled: true }))
  })

  it('selects SSE for an https:// URL', () => {
    // https:// follows the same SSE detection rule as http://.
    const { result } = renderHook(() => useRealtime({ url: 'https://api.example.com/sse' }))
    expect(result.current.transport).toBe('sse')
  })

  it('selects WebSocket for a ws:// URL', () => {
    // ws:// must trigger the WebSocket branch.
    const { result } = renderHook(() => useRealtime({ url: 'ws://localhost' }))
    expect(result.current.transport).toBe('websocket')
    expect(mockWs).toHaveBeenCalledWith(expect.objectContaining({ enabled: true }))
    expect(mockSse).toHaveBeenCalledWith(expect.objectContaining({ enabled: false }))
  })

  it('selects WebSocket for a wss:// URL', () => {
    // wss:// (secure WebSocket) must also trigger the WebSocket branch.
    const { result } = renderHook(() => useRealtime({ url: 'wss://api.example.com/socket.io' }))
    expect(result.current.transport).toBe('websocket')
  })

  it('forces SSE when transport: sse overrides a ws:// URL', () => {
    // An explicit transport override must take precedence over URL-based detection.
    const { result } = renderHook(() => useRealtime({ url: 'ws://localhost', transport: 'sse' }))
    expect(result.current.transport).toBe('sse')
    expect(mockSse).toHaveBeenCalledWith(expect.objectContaining({ enabled: true }))
  })

  it('forces WebSocket when transport: websocket overrides an http:// URL', () => {
    // An explicit transport: websocket must override the http URL auto-detection.
    const { result } = renderHook(() =>
      useRealtime({ url: 'http://localhost/realtime', transport: 'websocket' })
    )
    expect(result.current.transport).toBe('websocket')
    expect(mockWs).toHaveBeenCalledWith(expect.objectContaining({ enabled: true }))
  })

  it('behaves like auto when transport: auto is explicitly set', () => {
    // transport: auto must behave identically to omitting the transport option.
    const { result } = renderHook(() => useRealtime({ url: '/realtime/sse', transport: 'auto' }))
    expect(result.current.transport).toBe('sse')
  })

  it('exposes emit as undefined for the SSE branch', () => {
    // The SSE path has no full-duplex emit; consumers must handle this absence.
    const { result } = renderHook(() => useRealtime({ url: '/realtime/sse' }))
    // TypeScript types it as `never`; at runtime the property is undefined.
    expect(result.current.emit).toBeUndefined()
  })

  it('forwards withCredentials to the SSE hook when provided', () => {
    // withCredentials must reach useRealtimeSse when the SSE transport is active.
    renderHook(() => useRealtime({ url: '/realtime/sse', withCredentials: true }))
    expect(mockSse).toHaveBeenCalledWith(expect.objectContaining({ withCredentials: true }))
  })

  it('forwards auth to the WS hook when provided', () => {
    // auth credentials must be passed through to useRealtimeWs for the handshake.
    renderHook(() => useRealtime({ url: 'ws://localhost', auth: { token: 'secret' } }))
    expect(mockWs).toHaveBeenCalledWith(expect.objectContaining({ auth: { token: 'secret' } }))
  })

  it('forwards path to the WS hook when provided', () => {
    // A custom socket.io path must be forwarded to useRealtimeWs unchanged.
    renderHook(() => useRealtime({ url: 'ws://localhost', path: '/custom-io' }))
    expect(mockWs).toHaveBeenCalledWith(expect.objectContaining({ path: '/custom-io' }))
  })

  it.each([true, false])('forwards websocketOnly %p to the WS hook', (websocketOnly) => {
    // The option reaches the socket only if the universal hook hands it on; unset must stay unset.
    renderHook(() => useRealtime({ url: 'ws://localhost', websocketOnly }))
    expect(mockWs).toHaveBeenCalledWith(expect.objectContaining({ websocketOnly }))
  })

  it('leaves websocketOnly out of the WS options when unset', () => {
    renderHook(() => useRealtime({ url: 'ws://localhost' }))
    expect(mockWs.mock.calls[0]?.[0]).not.toHaveProperty('websocketOnly')
  })

  it('forwards the SSE-only tuning options to the SSE hook when provided', () => {
    // Subscribing to application event names and bounding the retry policy are
    // useless unless they survive the trip through the universal hook.
    const resolveUrl = () => '/resolved'
    const onReconnectDecision = () => 'retry' as const
    renderHook(() =>
      useRealtime({
        url: '/realtime/sse',
        eventNames: ['order.created'],
        reconnectInitialMs: 250,
        reconnectMaxMs: 5_000,
        maxAttempts: 3,
        resolveUrl,
        onReconnectDecision
      })
    )
    expect(mockSse).toHaveBeenCalledWith(
      expect.objectContaining({
        resolveUrl,
        onReconnectDecision,
        eventNames: ['order.created'],
        reconnectInitialMs: 250,
        reconnectMaxMs: 5_000,
        maxAttempts: 3
      })
    )
  })

  it('omits the SSE-only tuning options when the caller did not set them', () => {
    // Passing them through as explicit `undefined` would override the hook defaults.
    renderHook(() => useRealtime({ url: '/realtime/sse' }))
    const passed = mockSse.mock.calls[0]?.[0]
    expect(passed).not.toHaveProperty('eventNames')
    expect(passed).not.toHaveProperty('reconnectInitialMs')
    expect(passed).not.toHaveProperty('reconnectMaxMs')
    expect(passed).not.toHaveProperty('maxAttempts')
    expect(passed).not.toHaveProperty('resolveUrl')
    expect(passed).not.toHaveProperty('onReconnectDecision')
  })

  it('reports a zero reconnect count on the WebSocket branch', () => {
    // Socket.IO owns its own retry policy, but the return shape must not change
    // between branches or every consumer needs a transport check.
    const { result } = renderHook(() => useRealtime({ url: 'ws://localhost' }))
    expect(result.current.reconnectAttempts).toBe(0)
  })
})

describe('useRealtime — option forwarding', () => {
  it('treats transport: auto on a ws:// URL as detection, not as a transport name', () => {
    // `auto` must fall through to URL detection; taken literally it would match no transport and
    // silently select SSE for a WebSocket URL.
    const { result } = renderHook(() => useRealtime({ url: 'ws://localhost', transport: 'auto' }))
    expect(result.current.transport).toBe('websocket')
    expect(mockWs).toHaveBeenCalledWith(expect.objectContaining({ enabled: true }))
  })

  it('omits withCredentials from the SSE hook when the caller did not set it', () => {
    // An explicit `undefined` would override the SSE hook's own default.
    renderHook(() => useRealtime({ url: '/realtime/sse' }))
    expect(mockSse.mock.calls[0]?.[0]).not.toHaveProperty('withCredentials')
  })

  it('omits auth and path from the WebSocket hook when the caller did not set them', () => {
    // An explicit `undefined` would override the WebSocket hook's own defaults.
    renderHook(() => useRealtime({ url: 'ws://localhost' }))
    const passed = mockWs.mock.calls[0]?.[0]
    expect(passed).not.toHaveProperty('auth')
    expect(passed).not.toHaveProperty('path')
  })
})

describe('useRealtime — enabled and closeReason', () => {
  // Scenario: enabled is false on either transport. Expected: both internal hooks are disabled.
  it.each(['/realtime/sse', 'ws://localhost'])('disables both transports for %s', (url) => {
    renderHook(() => useRealtime({ url, enabled: false }))

    expect(mockSse).toHaveBeenCalledWith(expect.objectContaining({ enabled: false }))
    expect(mockWs).toHaveBeenCalledWith(expect.objectContaining({ enabled: false }))
  })

  // Scenario: enabled is true. Expected: the transport of the url is enabled.
  it('keeps the selected transport enabled when enabled is true', () => {
    renderHook(() => useRealtime({ url: '/realtime/sse', enabled: true }))

    expect(mockSse).toHaveBeenCalledWith(expect.objectContaining({ enabled: true }))
  })

  // Scenario: the WebSocket branch. Expected: closeReason is present and says none.
  it('reports closeReason none on WebSocket', () => {
    const { result } = renderHook(() => useRealtime({ url: 'ws://localhost' }))

    expect(result.current.closeReason).toBe('none')
  })

  // Scenario: the WebSocket hook reports a refusal. Expected: the caller reads it.
  it('passes on the closeReason of the WebSocket hook', () => {
    mockWs.mockReturnValueOnce({
      connected: false,
      events: [],
      lastEvent: undefined,
      error: undefined,
      closeReason: 'reauthentication_failed',
      emit: jest.fn(),
      reconnect: jest.fn()
    })
    const { result } = renderHook(() => useRealtime({ url: 'ws://localhost' }))

    expect(result.current.closeReason).toBe('reauthentication_failed')
  })
})
