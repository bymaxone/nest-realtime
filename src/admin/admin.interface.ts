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
  /** Bounds of the test emit. */
  readonly testEmit?: AdminTestEmitOptions
}

/** Bounds of the test emit. */
export interface AdminTestEmitOptions {
  /** Allows `emitPlatform` to reach every connection. `false` when left out. */
  readonly isBroadcastAllowed?: boolean
  /** The most bytes a serialized payload may take: 16384 when left out, at most 1048576. */
  readonly maxPayloadBytes?: number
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
  /** `false` when `skipped` is above zero. */
  readonly isComplete: boolean
  /**
   * Fields of the snapshot hash this read could not count. A field an instance has replaced with a
   * newer one is left out as well and is not counted here.
   */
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

/**
 * Who asked for an action. Every part comes from the application's verified context, such as the
 * authenticated principal, and never from a request body.
 */
export interface AdminActor {
  /** 1 to 200 printable characters. */
  readonly id: string
  /** Which side of the application the actor belongs to, such as `'platform'`. */
  readonly plane?: string
  /** The actor's own tenant. */
  readonly tenantId?: string
}

/** Where a tenant-scoped test event may go. The tenant is the one of the call, never another. */
export type TenantEmitTarget =
  { readonly kind: 'user'; readonly userId: string } | { readonly kind: 'tenant' }

/** Where a platform operator's test event may go. */
export type PlatformEmitTarget =
  | { readonly kind: 'user'; readonly userId: string }
  | { readonly kind: 'tenant'; readonly tenantId: string }
  | { readonly kind: 'room'; readonly roomId: string }
  | { readonly kind: 'all'; readonly isConfirmed: true }

/** Parameters of `emit`. */
export interface TestEmitParams {
  /** The scope: from the authenticated principal. */
  readonly tenantId: string
  readonly actor: AdminActor
  readonly target: TenantEmitTarget
  /** 1 to 128 characters of `A-Z a-z 0-9 _ . : -`, naming no event the library or a client uses. */
  readonly event: string
  /** Anything `JSON.stringify` accepts; `undefined` is sent as `null`. */
  readonly payload: unknown
}

/** Parameters of `emitPlatform`. */
export interface PlatformTestEmitParams {
  readonly actor: AdminActor
  readonly target: PlatformEmitTarget
  /** 1 to 128 characters of `A-Z a-z 0-9 _ . : -`, naming no event the library or a client uses. */
  readonly event: string
  /** Anything `JSON.stringify` accepts; `undefined` is sent as `null`. */
  readonly payload: unknown
}

/** What a test emit did. */
export interface TestEmitResult {
  readonly scope: 'instance'
  /**
   * Connections of this instance the event was aimed at when it was sent. It is not a delivery
   * receipt: it does not say that any client received the event.
   */
  readonly localConnections: number
  /**
   * Whether the event was also handed to a path that reaches other instances. `false` means the
   * library cannot confirm a cross-instance path; it does not say that no other instance exists.
   */
  readonly isPublishedToCluster: boolean
  /** Bytes of the serialized payload. */
  readonly payloadBytes: number
  /** ISO 8601. */
  readonly at: string
}

/** Where an audited action was aimed; `id` is `null` when it names nobody. */
export interface AdminAuditTarget {
  readonly kind: 'user' | 'tenant' | 'room' | 'all'
  readonly id: string | null
}

/** One audit record of an action. It never carries the payload. */
export interface AdminAuditEntry {
  readonly action: 'realtime.test.emit'
  readonly actor: AdminActor
  /** `null` when the target of a refused call could not be read. */
  readonly target: AdminAuditTarget | null
  /** `'requested'` before the event is sent, then `'succeeded'` or `'failed'`. */
  readonly outcome: 'requested' | 'succeeded' | 'failed'
  /** ISO 8601. */
  readonly at: string
  readonly details: {
    readonly event: string
    readonly payloadBytes: number | null
    /** The tenant a tenant-scoped call was made for. */
    readonly tenantId?: string
    readonly localConnections?: number
    /** The library's error code of a failure that has one. */
    readonly code?: string
  }
}

/** Where the application records actions; provided under `REALTIME_ADMIN_AUDIT`. */
export interface IRealtimeAdminAuditSink {
  /** Writes one record; a throw, or no answer within `hookTimeoutMs`, counts as not written. */
  record(entry: AdminAuditEntry): void | Promise<void>
}
