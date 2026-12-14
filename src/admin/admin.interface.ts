/**
 * @fileoverview The shapes the admin subpath takes and answers with.
 * @layer contracts
 */

/** Which transport a connection belongs to. */
export type AdminTransport = 'sse' | 'websocket'

/**
 * The part of a Redis client the cluster view calls, in the shape `ioredis` has. The library opens no
 * connection: the client is the application's.
 */
export interface RedisLike {
  /** Writes one field of a hash. */
  hset(key: string, field: string, value: string): unknown
  /** Reads every field of a hash. */
  hgetall(key: string): unknown
  /** Removes fields of a hash. */
  hdel(key: string, ...fields: string[]): unknown
}

/** Where instances write their summaries so that any one of them can add them up. */
export interface AdminSnapshotOptions {
  /** The application's Redis client. */
  readonly client: RedisLike
  /** The hash that holds one field for each instance. Every instance of one cluster uses the same. */
  readonly key: string
  /** How often this instance writes, in milliseconds. Every instance of one cluster uses the same. */
  readonly intervalMs?: number
}

/** What `BymaxRealtimeAdminModule` is configured with. */
export interface RealtimeAdminOptions {
  /** Turns the cluster view on; without it, every figure is this instance's. */
  readonly snapshots?: AdminSnapshotOptions
}

/** The effective configuration of the running library, with no secret and no host object in it. */
export interface RealtimeAdminConfig {
  readonly instanceId: string
  readonly transport: 'sse' | 'websocket' | 'both'
  readonly isPubSubDistributed: boolean
  readonly isPubSubReady: boolean
  readonly hasOfflineQueue: boolean
  readonly limits: {
    readonly maxConnections: number
    readonly maxPendingHandshakes: number
    readonly authenticateTimeoutMs: number
    readonly hookTimeoutMs: number
    readonly onConnectFailure: 'ignore' | 'close'
  }
  readonly sse: null | {
    readonly endpoint: string
    readonly heartbeatMs: number
    readonly maxConnectionsPerUser: number
    readonly replayBufferSize: number
    readonly replayTtlMs: number
    readonly replayMaxIdleUsers: number
    readonly maxQueuedEvents: number
    readonly maxQueuedBytes: number
    readonly stallHeartbeats: number
    readonly isConnectionEventEmitted: boolean
  }
  readonly websocket: null | {
    readonly namespace: string
    readonly maxConnectionsPerUser: number
    readonly isWebsocketOnly: boolean
    readonly allowedOrigins: readonly string[] | null
    readonly corsOrigins: readonly string[] | 'any' | 'none' | 'dynamic' | null
    readonly pingIntervalMs: number | null
    readonly pingTimeoutMs: number | null
    readonly maxHttpBufferSize: number | null
    readonly hasRedisAdapter: boolean
  }
  readonly reauthentication: null | {
    readonly intervalSeconds: number
    readonly onFailure: 'disconnect' | 'event'
    readonly cacheTtlMs: number
    readonly revalidateTimeoutMs: number
    readonly concurrency: number
  }
  readonly reserved: {
    readonly eventNames: readonly string[]
    readonly roomPrefixes: readonly string[]
  }
  readonly bounds: {
    readonly defaultLimit: number
    readonly maxLimit: number
    readonly maxPayloadBytes: number
    readonly maxEventNameLength: number
    readonly maxRoomNameLength: number
    readonly maxSnapshotFields: number
    readonly snapshotIntervalMs: number | null
  }
  readonly testEmit: { readonly isConfigured: boolean; readonly isBroadcastAllowed: boolean }
  readonly metricNames: readonly string[]
}

/** Open connections, by transport. */
export interface ConnectionTotals {
  readonly total: number
  readonly sse: number
  readonly websocket: number
}

/** What this instance holds now. */
export interface InstanceSummary {
  readonly scope: 'instance'
  readonly instanceId: string
  readonly connections: ConnectionTotals
  readonly users: number
  /** Rooms the application named that have a member on this instance. */
  readonly rooms: number
  readonly roomsScope: 'instance'
  readonly capacity: { readonly maxConnections: number; readonly used: number }
  /** When this instance started counting, in epoch milliseconds. */
  readonly since: number
}

/** One instance's part of a cluster summary. */
export interface ClusterInstance {
  readonly instanceId: string
  readonly connections: ConnectionTotals
  readonly users: number
  readonly rooms: number
  /** When the figures were taken, in epoch milliseconds. */
  readonly at: number
  readonly isSelf: boolean
}

/** Every instance that reported, added up. */
export interface ClusterSummary {
  /** `'instance'` when no snapshot store is configured. */
  readonly scope: 'cluster' | 'instance'
  /** `false` when this read left a field of the snapshot hash out. */
  readonly isComplete: boolean
  /** Fields left out: stale, not understood, or past the ceiling on a read. */
  readonly skipped: number
  readonly instances: readonly ClusterInstance[]
  readonly connections: ConnectionTotals
  /** `null` in cluster scope: one user on two instances cannot be told from two users. */
  readonly users: number | null
  readonly roomsScope: 'instance'
}

/** One tenant's connections on this instance. */
export interface TenantSummary {
  readonly tenantId: string
  readonly connections: Readonly<Record<AdminTransport, number>>
  readonly users: number
  readonly scope: 'instance'
}

/** One connection, with nothing in it that authenticates anybody. */
export interface ConnectionView {
  readonly connectionId: string
  readonly userId: string
  readonly tenantId: string | null
  readonly transport: AdminTransport
  /** ISO 8601. */
  readonly connectedAt: string
  /** The address with its host part replaced. */
  readonly maskedIp: string
  readonly userAgent: string | null
  readonly rooms: number
}

/** What a room is named after. */
export type RoomKind = 'user' | 'tenant' | 'application'

/** One room on this instance. */
export interface RoomView {
  readonly roomId: string
  readonly kind: RoomKind
  /** Connections of this instance in the room. */
  readonly members: number
}

/** One page of a listing. */
export interface AdminPage<T> {
  readonly items: readonly T[]
  /** `null` on the last page. */
  readonly nextCursor: string | null
  readonly scope: 'instance'
}

/** Parameters of `getTenantSummary`. */
export interface TenantParams {
  readonly tenantId: string
}

/** Parameters of `listConnections`. */
export interface ListConnectionsParams {
  readonly tenantId: string
  readonly transport?: AdminTransport
  readonly userId?: string
  readonly limit?: number
  readonly cursor?: string
}

/** Parameters of `listRooms`. */
export interface ListRoomsParams {
  readonly tenantId: string
  readonly limit?: number
  readonly cursor?: string
}

/** Parameters of `listRoomsPlatform`. */
export interface ListRoomsPlatformParams {
  readonly prefix?: string
  readonly limit?: number
  readonly cursor?: string
}

/** Parameters of `getRoom`. */
export interface GetRoomParams {
  readonly roomId: string
  /** The scope: from the authenticated principal. A call without it is refused. */
  readonly tenantId: string
}

/** Parameters of `getRoomPlatform`. */
export interface GetRoomPlatformParams {
  readonly roomId: string
}
