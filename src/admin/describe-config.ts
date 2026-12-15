/**
 * @fileoverview The effective configuration, built field by field from scalars.
 * @layer utils
 *
 * Nothing is copied by spreading a host's object: the options hold the authenticator, the bus and a
 * Redis client, each of which may hold a password. A field is here because it is named here.
 */
import {
  ADMISSION_ROOM_LIMITS,
  DEFAULT_AUTHENTICATE_TIMEOUT_MS,
  DEFAULT_HOOK_TIMEOUT_MS,
  DEFAULT_MAX_CONNECTIONS,
  DEFAULT_MAX_PENDING_HANDSHAKES,
  DEFAULT_SSE,
  DEFAULT_WS_MAX_CONNECTIONS_PER_USER,
  REALTIME_METRIC_NAMES,
  RESERVED_EVENT_NAMES,
  ROOM_PREFIXES,
  hostMethod,
  isArray,
  resolvePolicy,
  socketNamespace
} from '@bymax-one/nest-realtime/internal'
import type { BymaxRealtimeModuleOptions } from '@bymax-one/nest-realtime/internal'
import {
  DEFAULT_PAGE_LIMIT,
  MAX_EVENT_NAME_LENGTH,
  MAX_PAGE_LIMIT,
  MAX_SNAPSHOT_FIELDS
} from './admin.constants'
import type { RealtimeAdminConfig } from './admin.interface'

/** What the description needs besides the module's options. */
export interface ConfigSources {
  readonly options: BymaxRealtimeModuleOptions
  readonly instanceId: string
  readonly isPubSubDistributed: boolean
  readonly isPubSubReady: boolean
  readonly snapshotIntervalMs: number | null
  readonly testEmit: RealtimeAdminConfig['testEmit']
  readonly maxPayloadBytes: number
}

/** The SSE settings, or `null` when the module serves no SSE. */
function sseConfig(options: BymaxRealtimeModuleOptions): RealtimeAdminConfig['sse'] {
  if (options.transport === 'websocket') return null
  const sse = { ...DEFAULT_SSE, ...options.sse }
  return {
    endpoint: sse.endpoint,
    heartbeatMs: sse.heartbeatMs,
    maxConnectionsPerUser: sse.maxConnectionsPerUser,
    replayBufferSize: sse.replayBufferSize,
    replayTtlMs: sse.replayTtlMs,
    replayMaxIdleUsers: sse.replayMaxIdleUsers,
    maxQueuedEvents: sse.maxQueuedEvents,
    maxQueuedBytes: sse.maxQueuedBytes,
    stallHeartbeats: sse.stallHeartbeats,
    isConnectionEventEmitted: sse.emitConnectionEvent
  }
}

/** The CORS origins of `websocket.cors` as a list, or the word for what cannot be listed. */
function corsOrigins(
  origin: unknown
): NonNullable<RealtimeAdminConfig['websocket']>['corsOrigins'] {
  if (origin === undefined || origin === null) return null
  if (origin === true || origin === '*') return 'any'
  if (origin === false) return 'none'
  if (typeof origin === 'string') return [origin]
  if (!isArray(origin)) return 'dynamic'
  const listed = origin.filter((entry): entry is string => typeof entry === 'string')
  return listed.length === origin.length ? listed : 'dynamic'
}

/** The WebSocket settings, or `null` when the module serves no WebSocket. */
function websocketConfig(options: BymaxRealtimeModuleOptions): RealtimeAdminConfig['websocket'] {
  if (options.transport === 'sse') return null
  const websocket = options.websocket ?? {}
  return {
    namespace: socketNamespace(websocket.namespace),
    maxConnectionsPerUser: websocket.maxConnectionsPerUser ?? DEFAULT_WS_MAX_CONNECTIONS_PER_USER,
    isWebsocketOnly: websocket.websocketOnly === true,
    allowedOrigins: websocket.allowedOrigins === undefined ? null : [...websocket.allowedOrigins],
    corsOrigins: corsOrigins(websocket.cors?.origin),
    pingIntervalMs: websocket.pingIntervalMs ?? null,
    pingTimeoutMs: websocket.pingTimeoutMs ?? null,
    maxHttpBufferSize: websocket.maxHttpBufferSize ?? null,
    hasRedisAdapter: websocket.redisAdapter !== undefined
  }
}

/** The re-authentication policy, or `null` when the authenticator offers nothing to revalidate with. */
function reauthenticationConfig(
  options: BymaxRealtimeModuleOptions
): RealtimeAdminConfig['reauthentication'] {
  if (hostMethod(options.authenticator, 'revalidate') === undefined) return null
  const policy = resolvePolicy(options.reauthenticationPolicy)
  return {
    intervalSeconds: policy.intervalSeconds,
    onFailure: policy.onFailure,
    cacheTtlMs: policy.cacheTtlMs,
    revalidateTimeoutMs: policy.revalidateTimeoutMs,
    concurrency: policy.concurrency
  }
}

/**
 * The configuration in effect, with the library's default wherever an option was left out. The three
 * Socket.IO server settings are the exception: they answer `null` when not set.
 *
 * @param sources - The options and what only the running instance knows.
 */
export function describeConfig(sources: ConfigSources): RealtimeAdminConfig {
  const { options } = sources
  return {
    instanceId: sources.instanceId,
    transport: options.transport,
    isPubSubDistributed: sources.isPubSubDistributed,
    isPubSubReady: sources.isPubSubReady,
    hasOfflineQueue: options.offlineQueue !== undefined,
    limits: {
      maxConnections: options.maxConnections ?? DEFAULT_MAX_CONNECTIONS,
      maxPendingHandshakes: options.maxPendingHandshakes ?? DEFAULT_MAX_PENDING_HANDSHAKES,
      authenticateTimeoutMs: options.authenticateTimeoutMs ?? DEFAULT_AUTHENTICATE_TIMEOUT_MS,
      hookTimeoutMs: options.hookTimeoutMs ?? DEFAULT_HOOK_TIMEOUT_MS,
      onConnectFailure: options.onConnectFailure === 'close' ? 'close' : 'ignore'
    },
    sse: sseConfig(options),
    websocket: websocketConfig(options),
    reauthentication: reauthenticationConfig(options),
    reserved: {
      eventNames: Object.values(RESERVED_EVENT_NAMES),
      roomPrefixes: [`${ROOM_PREFIXES.USER}:`, `${ROOM_PREFIXES.TENANT}:`, 'connection:']
    },
    bounds: {
      defaultLimit: DEFAULT_PAGE_LIMIT,
      maxLimit: MAX_PAGE_LIMIT,
      maxPayloadBytes: sources.maxPayloadBytes,
      maxEventNameLength: MAX_EVENT_NAME_LENGTH,
      maxRoomNameLength: ADMISSION_ROOM_LIMITS.MAX_ROOM_NAME_LENGTH,
      maxSnapshotFields: MAX_SNAPSHOT_FIELDS,
      snapshotIntervalMs: sources.snapshotIntervalMs
    },
    testEmit: {
      isConfigured: sources.testEmit.isConfigured,
      isBroadcastAllowed: sources.testEmit.isBroadcastAllowed
    },
    metricNames: Object.values(REALTIME_METRIC_NAMES)
  }
}
