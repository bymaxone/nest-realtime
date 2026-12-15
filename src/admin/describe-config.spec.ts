/**
 * @fileoverview Unit tests for the description of the configuration in effect.
 * @layer utils
 */
import type { BymaxRealtimeModuleOptions } from '@bymax-one/nest-realtime/internal'
import { describeConfig } from './describe-config'

/** The description of a module configured with `options`. */
function described(options: Record<string, unknown>) {
  return describeConfig({
    options: {
      authenticator: { authenticate: async () => null },
      ...options
    } as unknown as BymaxRealtimeModuleOptions,
    instanceId: 'i1',
    isPubSubDistributed: false,
    isPubSubReady: true,
    snapshotIntervalMs: null,
    testEmit: { isConfigured: false, isBroadcastAllowed: false },
    maxPayloadBytes: 16_384
  })
}

describe('describeConfig', () => {
  // With nothing set, every figure is the library's own default.
  it('answers the defaults of an SSE module', () => {
    expect(described({ transport: 'sse' })).toStrictEqual({
      instanceId: 'i1',
      transport: 'sse',
      isPubSubDistributed: false,
      isPubSubReady: true,
      hasOfflineQueue: false,
      limits: {
        maxConnections: 10_000,
        maxPendingHandshakes: 1_000,
        authenticateTimeoutMs: 10_000,
        hookTimeoutMs: 5_000,
        onConnectFailure: 'ignore'
      },
      sse: {
        endpoint: '/realtime/sse',
        heartbeatMs: 30_000,
        maxConnectionsPerUser: 5,
        replayBufferSize: 100,
        replayTtlMs: 300_000,
        replayMaxIdleUsers: expect.any(Number),
        maxQueuedEvents: expect.any(Number),
        maxQueuedBytes: expect.any(Number),
        stallHeartbeats: expect.any(Number),
        isConnectionEventEmitted: true
      },
      websocket: null,
      reauthentication: null,
      reserved: {
        eventNames: expect.arrayContaining(['connection:established', 'error']),
        roomPrefixes: ['user:', 'tenant:', 'connection:']
      },
      bounds: {
        defaultLimit: 50,
        maxLimit: 200,
        maxPayloadBytes: 16_384,
        maxEventNameLength: 128,
        maxRoomNameLength: 256,
        maxSnapshotFields: 1000,
        snapshotIntervalMs: null
      },
      testEmit: { isConfigured: false, isBroadcastAllowed: false },
      metricNames: expect.arrayContaining(['bymax_realtime_connections'])
    })
  })

  // What the host set is what is reported.
  it('answers what was set', () => {
    const config = described({
      transport: 'both',
      maxConnections: 7,
      maxPendingHandshakes: 8,
      authenticateTimeoutMs: 9,
      hookTimeoutMs: 10,
      onConnectFailure: 'close',
      offlineQueue: {},
      sse: { heartbeatMs: 1_000, emitConnectionEvent: false },
      websocket: {
        namespace: 'live',
        maxConnectionsPerUser: 2,
        websocketOnly: true,
        allowedOrigins: ['https://a.example'],
        cors: { origin: 'https://b.example' },
        pingIntervalMs: 11,
        pingTimeoutMs: 12,
        maxHttpBufferSize: 13,
        redisAdapter: {}
      }
    })
    expect(config.limits).toEqual({
      maxConnections: 7,
      maxPendingHandshakes: 8,
      authenticateTimeoutMs: 9,
      hookTimeoutMs: 10,
      onConnectFailure: 'close'
    })
    expect(config.hasOfflineQueue).toBe(true)
    expect(config.sse).toMatchObject({ heartbeatMs: 1_000, isConnectionEventEmitted: false })
    expect(config.websocket).toStrictEqual({
      namespace: '/live',
      maxConnectionsPerUser: 2,
      isWebsocketOnly: true,
      allowedOrigins: ['https://a.example'],
      corsOrigins: ['https://b.example'],
      pingIntervalMs: 11,
      pingTimeoutMs: 12,
      maxHttpBufferSize: 13,
      hasRedisAdapter: true
    })
  })

  // A WebSocket-only module has no SSE block, and reports an unset server setting as null.
  it('answers null where nothing was set on a WebSocket module', () => {
    const config = described({ transport: 'websocket' })
    expect(config.sse).toBeNull()
    expect(config.websocket).toStrictEqual({
      namespace: '/',
      maxConnectionsPerUser: 5,
      isWebsocketOnly: false,
      allowedOrigins: null,
      corsOrigins: null,
      pingIntervalMs: null,
      pingTimeoutMs: null,
      maxHttpBufferSize: null,
      hasRedisAdapter: false
    })
  })

  // Origins that are strings are listed; anything that decides at run time is only named.
  it.each([
    [true, 'any'],
    ['*', 'any'],
    [false, 'none'],
    [['https://a.example'], ['https://a.example']],
    [/secret-host/, 'dynamic'],
    [['https://a.example', /x/], 'dynamic'],
    [() => true, 'dynamic'],
    [null, null]
  ])('reports a CORS origin of %p as %p', (origin, expected) => {
    expect(
      described({ transport: 'websocket', websocket: { cors: { origin } } }).websocket
    ).toMatchObject({ corsOrigins: expected })
  })

  // The policy is reported only when the authenticator can be asked again.
  it('reports the re-authentication policy of a revalidating authenticator', () => {
    const config = described({
      transport: 'sse',
      authenticator: { authenticate: async () => null, revalidate: async () => null },
      reauthenticationPolicy: { intervalSeconds: 60 }
    })
    expect(config.reauthentication).toEqual({
      intervalSeconds: 60,
      onFailure: 'disconnect',
      cacheTtlMs: expect.any(Number),
      revalidateTimeoutMs: expect.any(Number),
      concurrency: expect.any(Number)
    })
  })

  // Nothing of a host object, a password or a pattern's source reaches the answer.
  it('holds no secret and no host object', () => {
    class SecretBus {
      password = 'hunter2'
      host = 'redis.internal'
    }
    const config = described({
      transport: 'both',
      authenticator: { authenticate: async () => null, secret: 'jwt-secret' },
      pubsub: new SecretBus(),
      offlineQueue: { url: 'redis://:hunter2@redis.internal' },
      websocket: {
        cors: { origin: /secret-host/, credentials: true },
        redisAdapter: { pubClient: new SecretBus() }
      }
    })
    const text = JSON.stringify(config)
    expect(text).not.toMatch(/hunter2|redis\.internal|jwt-secret|secret-host/)
    expect(JSON.parse(text)).toStrictEqual(config)
  })
})
