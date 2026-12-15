/**
 * @fileoverview ITransport implementation over Socket.IO (opt-in WebSocket transport).
 * @layer transport
 */
import { createHash } from 'node:crypto'
import { Inject, Injectable, Logger, Optional } from '@nestjs/common'
import type { Server, Socket } from 'socket.io'
import {
  assertBuiltinsIntact,
  callHostMethod,
  ConnectionRegistry,
  RoomRegistry,
  REALTIME_HOOKS_TOKEN,
  REALTIME_OPTIONS_TOKEN,
  ROOM_PREFIXES,
  REALTIME_ERROR_CODES,
  unavailableError,
  runHook,
  DEFAULT_HOOK_TIMEOUT_MS,
  AuthenticationGate,
  ConnectionAdmission,
  RealtimeMetricsTally,
  logEvent,
  UNBOUNDED_TICKET,
  refuseIllFormedAim,
  refuseReservedRoom,
  requireRoomName,
  requireUserId,
  shielded,
  DEFAULT_WS_MAX_CONNECTIONS_PER_USER
} from '@bymax-one/nest-realtime/internal'
import type {
  ITransport,
  ConnectionAuthContext,
  AuthenticationResult,
  IConnectionLifecycleHooks,
  BymaxRealtimeModuleOptions,
  AdmissionTicket,
  EmitAim,
  IReportingTransport
} from '@bymax-one/nest-realtime/internal'
import { ConnectHookFailure } from './connect-hook-failure'
import { hasRedisAdapter } from './realtime-io-adapter'

/**
 * Prefix of the per-socket room each connection joins at registration. It makes
 * a single connection addressable as `connection:{connectionId}` so revocation
 * can target it via the adapter-aware `disconnectSockets`, reaching the socket on
 * whatever node currently holds it (cross-node revocation under
 * `@socket.io/redis-adapter`). This is an internal addressing room, not a
 * consumer-facing application room.
 */
const CONNECTION_ROOM_PREFIX = 'connection'

/**
 * The room of one user's sockets under one tenant, internal like the per-socket room: it takes the
 * same reserved prefix, so no application can join a client to it, and it is not mirrored in the
 * room registry. The tenant's length keeps two different pairs from spelling one string, and the
 * digest keeps the name short whatever the ids are. It reads the string as UTF-16, its own code
 * units: a UTF-8 reading would replace every lone surrogate with the same character.
 */
function tenantUserRoom(tenantId: string, userId: string): string {
  const pair = `${tenantId.length}:${tenantId}${userId}`
  return `${CONNECTION_ROOM_PREFIX}:tenant-user:${createHash('sha256').update(pair, 'utf16le').digest('hex')}`
}

/** The name an emit is logged under while no server is attached. */
const EMIT_OPERATIONS: Readonly<Record<EmitAim['kind'], string>> = {
  user: 'emitToUser',
  'tenant-user': 'emitToTenantUser',
  tenant: 'emitToTenant',
  room: 'emitToRoom',
  all: 'broadcast'
}

/** The room that holds an aim's sockets; `undefined` stands for every socket. */
function roomOf(aim: EmitAim): string | undefined {
  switch (aim.kind) {
    case 'user':
      return `${ROOM_PREFIXES.USER}:${aim.userId}`
    case 'tenant-user':
      return tenantUserRoom(aim.tenantId, aim.userId)
    case 'tenant':
      return `${ROOM_PREFIXES.TENANT}:${aim.tenantId}`
    case 'room':
      return aim.roomId
    case 'all':
      return undefined
  }
}

/**
 * WebSocket transport implementing `ITransport` over a Socket.IO `Server`.
 *
 * Emit methods call `server.to(room).emit(event, data)`. Cross-instance fan-out
 * is handled exclusively by `@socket.io/redis-adapter` (spec §11.4) — this class
 * never calls `IRealtimePubSub.publish` for WS messages.
 *
 * The Socket.IO `Server` instance is injected lazily via `setServer` (called by
 * `RealtimeGateway.afterInit`) because the server only exists after NestJS boots
 * the gateway. All emit methods are safe no-ops while the server is unset.
 */
@Injectable()
export class WebSocketTransport implements ITransport, IReportingTransport {
  readonly kind = <'websocket'>'websocket'
  private readonly logger = new Logger(WebSocketTransport.name)
  /** Nullable until the gateway's afterInit wires the instance. */
  private server: Server | null = null
  private warnedUnattached = false
  /** The reason each connection being revoked was given, for the `onDisconnect` that follows. */
  private readonly revokedWith = new WeakMap<object, string | undefined>()
  /** Set once shutdown begins; a handshake that arrives from then on is refused. */
  #shuttingDown = false

  constructor(
    @Inject(ConnectionRegistry) private readonly connections: ConnectionRegistry,
    @Inject(RoomRegistry) private readonly rooms: RoomRegistry,
    @Inject(AuthenticationGate) private readonly gate: AuthenticationGate,
    @Inject(REALTIME_HOOKS_TOKEN) private readonly hooks: IConnectionLifecycleHooks,
    @Inject(REALTIME_OPTIONS_TOKEN) private readonly options: BymaxRealtimeModuleOptions,
    // Optional so a transport built by hand keeps working; the module always provides it.
    @Optional()
    @Inject(ConnectionAdmission)
    private readonly admission?: ConnectionAdmission,
    // Optional so a transport built by hand keeps working; the module always provides it.
    @Optional()
    @Inject(RealtimeMetricsTally)
    private readonly tally?: RealtimeMetricsTally
  ) {}

  /**
   * Mark shutdown as begun at the first hook Nest runs on close. A slow `onModuleDestroy` in a module
   * nearer the root than the realtime module still runs first, and until it returns a handshake is
   * accepted; nothing the library owns runs earlier.
   *
   * Nest runs every module's `onModuleDestroy` before any `beforeApplicationShutdown`, and within a
   * phase it runs a module nearer the root before one it imports, so a slow `beforeApplicationShutdown`
   * in the host's root module runs before this transport's own, which is why the flag is set here.
   */
  onModuleDestroy(): void {
    this.#shuttingDown = true
  }

  /**
   * Mark shutdown as begun, for a caller that runs only this hook; `onModuleDestroy` already did.
   *
   * Socket.IO closes every connection that is open when the server closes, so no connection is
   * torn down here; a socket accepted after this point would only be closed a moment later, and
   * its authenticator may already depend on a store the host has closed.
   */
  async beforeApplicationShutdown(): Promise<void> {
    this.#shuttingDown = true
  }

  /** Whether shutdown has begun, after which a new handshake is refused. */
  get shuttingDown(): boolean {
    return this.#shuttingDown
  }

  /**
   * Wire the Socket.IO server. Called by `RealtimeGateway.afterInit`.
   *
   * Until this is called an emit delivers nothing and still resolves, with one warning for
   * the first, so the transport is safe to construct before the HTTP server is ready.
   *
   * @param server - The live Socket.IO `Server` instance from the NestJS gateway.
   */
  setServer(server: Server): void {
    this.server = server
    this.logger.log('Socket.IO server wired to WebSocketTransport')
  }

  /**
   * The attached server, or `null` before the gateway attaches one. An emit made before
   * then delivers nothing and still resolves; that is logged once, not once per emit.
   */
  private attached(op: string): Server | null {
    assertBuiltinsIntact()
    if (!this.server && !this.warnedUnattached) {
      this.warnedUnattached = true
      logEvent(
        this.logger,
        'warn',
        'REALTIME_SERVER_NOT_ATTACHED',
        'no WebSocket server is attached yet, so emits are dropped until the gateway initialises',
        { op }
      )
    }
    return this.server
  }

  /**
   * Resolve the map of locally-connected sockets, tolerating both server shapes.
   *
   * A root Socket.IO `Server` exposes the socket map at `.sockets.sockets` (its
   * `.sockets` is the root `Namespace`). When `websocket.namespace` is not the root,
   * Nest gives the gateway a `Namespace` instead, whose own
   * `.sockets` IS the socket map. Per-socket lookups (join/leave/disconnect) use
   * this indirection so they work under either shape.
   */
  private localSockets(): Map<string, Socket> | undefined {
    const server = this.server
    if (!server) return undefined
    // `Server` types `.sockets` as a `Namespace`; under a non-root namespace Nest hands over a `Namespace`
    // whose `.sockets` is the map itself, so the value is read once and tested at runtime.
    const held = server.sockets
    const sockets: unknown = held
    return sockets instanceof Map ? sockets : held.sockets
  }

  /**
   * Authenticate a handshake through the gate both transports share: bounded in time, and in how
   * many are waiting at once. The gateway calls this rather than the authenticator, which also
   * avoids injecting the token in it.
   *
   * @throws AuthenticationUnavailableError when too many handshakes are waiting, or this one did
   *   not settle in time.
   */
  authenticate(context: ConnectionAuthContext): Promise<AuthenticationResult | null> {
    return this.gate.authenticate(context)
  }

  /**
   * Register a freshly-authenticated WebSocket connection.
   *
   * Stores the connection record in `ConnectionRegistry` (with `subject: null` —
   * WS connections have no RxJS stream), auto-joins the canonical rooms, mirrors
   * membership into `RoomRegistry`, and fires the `onConnect` lifecycle hook.
   *
   * Cross-instance fan-out is handled by `@socket.io/redis-adapter`; this method
   * does not publish to `IRealtimePubSub`.
   *
   * @param socket - The authenticated Socket.IO socket instance.
   * @param auth - The resolved authentication result containing userId, tenantId, and roles.
   */
  async registerSocket(socket: Socket, auth: AuthenticationResult): Promise<void> {
    const connectedAt = new Date()
    this.connections.register({
      connectionId: socket.id,
      userId: auth.userId,
      tenantId: auth.tenantId,
      transport: 'websocket',
      ip: socket.handshake.address,
      userAgent: socket.handshake.headers['user-agent'],
      connectedAt,
      subject: null,
      close$: null,
      originalAuth: {
        userId: auth.userId,
        tenantId: auth.tenantId,
        roles: auth.roles,
        rooms: auth.rooms,
        metadata: auth.metadata
      }
    })

    await shielded(this.joinRooms(socket, auth))

    await shielded(this.evictBeyondLimit(auth.userId))

    const failed = await shielded(this.runOnConnect(socket, auth, connectedAt))
    if (!failed) return
    // Raised, the failure reaches the gateway, which logs it and disconnects the socket.
    // The host's error travels as the cause, so its text never enters the library's message.
    if (this.options.onConnectFailure === 'close') {
      throw new ConnectHookFailure(failed.error)
    }
    logEvent(
      this.logger,
      'error',
      'REALTIME_HOOK_FAILED',
      'onConnect hook failed',
      { hook: 'onConnect' },
      failed.error
    )
  }

  /**
   * Join the socket to its canonical rooms and the ones the authenticator named, here and in the registry. The rooms are the
   * admitted copy, walked by index: the joins are separated by `await`s, and the check that the built-ins the library calls are
   * the ones it recorded runs immediately before each of them, so a host cannot change what is joined between two of them.
   */
  private async joinRooms(socket: Socket, auth: AuthenticationResult): Promise<void> {
    const user = `${ROOM_PREFIXES.USER}:${auth.userId}`
    const tenant = auth.tenantId ? `${ROOM_PREFIXES.TENANT}:${auth.tenantId}` : undefined
    const named = auth.rooms ?? []
    await shielded(this.joinSocket(socket, user))
    if (tenant) await shielded(this.joinSocket(socket, tenant))
    // Per-connection room — enables adapter-aware cross-node revocation in disconnect().
    await shielded(this.joinSocket(socket, `${CONNECTION_ROOM_PREFIX}:${socket.id}`))
    if (auth.tenantId)
      await shielded(this.joinSocket(socket, tenantUserRoom(auth.tenantId, auth.userId)))
    for (let i = 0; i < named.length; i += 1)
      await shielded(this.joinSocket(socket, named[i] as string))

    this.recordJoin(socket.id, user)
    if (tenant) this.recordJoin(socket.id, tenant)
    for (let i = 0; i < named.length; i += 1) this.recordJoin(socket.id, named[i] as string)
  }

  /** Join one room in Socket.IO, after checking that the built-ins the library calls are what they were. */
  private async joinSocket(socket: Socket, room: string): Promise<void> {
    assertBuiltinsIntact()
    await socket.join(room)
  }

  /** Record one join in the registry, after the same check. */
  private recordJoin(connectionId: string, room: string): void {
    assertBuiltinsIntact()
    this.rooms.join(connectionId, room)
  }

  /** Run `onConnect` for a registered socket, bounded by `hookTimeoutMs`; resolves with its failure, if any. */
  private runOnConnect(
    socket: Socket,
    auth: AuthenticationResult,
    connectedAt: Date
  ): ReturnType<typeof runHook> {
    return runHook(
      () =>
        callHostMethod(this.hooks, 'onConnect', [
          {
            connectionId: socket.id,
            userId: auth.userId,
            tenantId: auth.tenantId,
            roles: auth.roles,
            metadata: auth.metadata,
            transport: 'websocket',
            ip: socket.handshake.address,
            userAgent: socket.handshake.headers['user-agent'],
            connectedAt
          }
        ]),
      this.options.hookTimeoutMs ?? DEFAULT_HOOK_TIMEOUT_MS
    )
  }

  /**
   * Unregister a disconnected WebSocket connection.
   *
   * Removes the record from `ConnectionRegistry`, clears all room membership
   * from `RoomRegistry`, and fires the `onDisconnect` lifecycle hook with the
   * computed `durationMs`.
   *
   * @param connectionId - The Socket.IO socket `id` of the disconnected connection.
   * @param reason - Forwarded to the `onDisconnect` hook, unless a revocation recorded its own.
   */
  async unregisterSocket(connectionId: string, reason?: string): Promise<void> {
    const record = this.connections.unregister(connectionId)
    if (!record) return
    this.rooms.leaveAll(connectionId)
    // The reason of a revocation outranks the one the socket's own close reports.
    reason = this.revokedWith.get(record) ?? reason
    const disconnectMeta = {
      connectionId,
      userId: record.userId,
      tenantId: record.tenantId,
      roles: record.originalAuth.roles,
      metadata: record.originalAuth.metadata,
      transport: <'websocket'>'websocket',
      ip: record.ip,
      userAgent: record.userAgent,
      connectedAt: record.connectedAt,
      durationMs: Date.now() - record.connectedAt.getTime(),
      ...(reason !== undefined ? { reason } : {})
    }
    const failed = await runHook(
      () => callHostMethod(this.hooks, 'onDisconnect', [disconnectMeta]),
      this.options.hookTimeoutMs ?? DEFAULT_HOOK_TIMEOUT_MS
    )
    if (failed) {
      logEvent(
        this.logger,
        'error',
        'REALTIME_HOOK_FAILED',
        `onDisconnect hook failed`,
        {
          hook: 'onDisconnect'
        },
        failed.error
      )
    }
  }

  /**
   * Send an event to every connection of a user (uses `user:{userId}` room).
   *
   * @param userId - Target user identifier.
   * @param event - Event name to emit.
   * @param data - Payload forwarded to all matching connections.
   */
  async emitToUser(userId: string, event: string, data: unknown): Promise<void> {
    await shielded(this.emitReporting({ kind: 'user', userId }, event, data))
  }

  /**
   * Send an event to every connection within a tenant (uses `tenant:{tenantId}` room).
   *
   * @param tenantId - Target tenant identifier.
   * @param event - Event name to emit.
   * @param data - Payload forwarded to all matching connections.
   */
  async emitToTenant(tenantId: string, event: string, data: unknown): Promise<void> {
    await shielded(this.emitReporting({ kind: 'tenant', tenantId }, event, data))
  }

  /**
   * Send an event to every connection in an arbitrary room.
   *
   * @param roomId - The fully-qualified room identifier (e.g., `user:u-1`, `tenant:t-1`).
   * @param event - Event name to emit.
   * @param data - Payload forwarded to all connections in the room.
   */
  async emitToRoom(roomId: string, event: string, data: unknown): Promise<void> {
    await shielded(this.emitReporting({ kind: 'room', roomId }, event, data))
  }

  /**
   * Broadcast an event to all connected clients.
   *
   * @param event - Event name to emit.
   * @param data - Payload forwarded to every connected socket.
   */
  async broadcast(event: string, data: unknown): Promise<void> {
    await shielded(this.emitReporting({ kind: 'all' }, event, data))
  }

  /**
   * Emit to whoever is aimed at, and say whether the server carries events to other instances.
   *
   * @internal The admin subpath calls it; applications call the `emitTo*` methods.
   * @remarks The Redis adapter publishes without answering the emit, so `true` says the adapter is
   * installed; a publish it then fails is logged by the adapter.
   */
  async emitReporting(aim: EmitAim, event: string, data: unknown): Promise<boolean> {
    if (aim.kind === 'room') requireRoomName('emitToRoom', aim.roomId)
    refuseIllFormedAim(aim)
    const server = this.attached(EMIT_OPERATIONS[aim.kind])
    if (server === null) return false
    const room = roomOf(aim)
    if (room === undefined) server.emit(event, data)
    else server.to(room).emit(event, data)
    this.tally?.emitted('websocket')
    const root: unknown = (server as { server?: unknown }).server ?? server
    return hasRedisAdapter(root)
  }

  /**
   * Join a connection to an additional room (updates both Socket.IO and `RoomRegistry`).
   *
   * @param connectionId - The socket `id` of the connection to join.
   * @param roomId - The room to join.
   */
  async joinRoom(connectionId: string, roomId: string): Promise<void> {
    refuseReservedRoom('joinRoom', roomId)
    const socket = this.localSockets()?.get(connectionId)
    if (socket) {
      await shielded(this.joinSocket(socket, roomId))
      this.recordJoin(connectionId, roomId)
    }
  }

  /**
   * Remove a connection from a room (updates both Socket.IO and `RoomRegistry`).
   *
   * @param connectionId - The socket `id` of the connection to remove.
   * @param roomId - The room to leave.
   */
  async leaveRoom(connectionId: string, roomId: string): Promise<void> {
    refuseReservedRoom('leaveRoom', roomId)
    const socket = this.localSockets()?.get(connectionId)
    if (socket) {
      await socket.leave(roomId)
      assertBuiltinsIntact()
      this.rooms.leave(connectionId, roomId)
    }
  }

  /**
   * Force-disconnect a specific connection — adapter-aware, so revocation works
   * across nodes.
   *
   * A socket local to this node is closed directly as a fast path, and its `onDisconnect`
   * receives `reason`; one closed on another node reports `CLIENT_DISCONNECT`. Regardless,
   * `disconnectSockets` is broadcast to the connection's `connection:{id}` room:
   * under `@socket.io/redis-adapter` this fans out to remote nodes, so a
   * connection pinned to another instance is still force-closed. The local socket
   * has already left the room by then, so the broadcast does not double-close it.
   *
   * @param connectionId - The socket `id` of the connection to disconnect.
   * @param reason - What `onDisconnect` receives for a socket held here.
   * @throws {Error} `REALTIME_TRANSPORT_UNAVAILABLE` when no server is attached or the
   *   fan-out throws: the revocation did not leave this node.
   */
  async disconnect(connectionId: string, reason?: string): Promise<void> {
    assertBuiltinsIntact()
    const server = this.server
    if (!server) {
      throw unavailableError(
        REALTIME_ERROR_CODES.TRANSPORT_UNAVAILABLE,
        WebSocketTransport.name,
        `the WebSocket server is not attached, so ${connectionId} cannot be revoked (server not attached)`,
        new Error('server not attached')
      )
    }
    try {
      this.close(connectionId, reason)
      server.in(`${CONNECTION_ROOM_PREFIX}:${connectionId}`).disconnectSockets(true)
    } catch (error) {
      throw unavailableError(
        REALTIME_ERROR_CODES.TRANSPORT_UNAVAILABLE,
        WebSocketTransport.name,
        `the revocation of ${connectionId} could not be sent`,
        error
      )
    }
  }

  /**
   * Disconnect every WebSocket connection of a user, on every node.
   *
   * The sockets this node holds are closed directly, and the adapter closes the room
   * `user:{userId}`, which reaches the sockets other nodes hold. `onDisconnect` receives
   * `reason` for the sockets held here; on other nodes it receives `CLIENT_DISCONNECT`.
   *
   * @throws {Error} `REALTIME_TRANSPORT_UNAVAILABLE` when no server is attached or the
   *   fan-out throws: the revocation did not leave this node.
   */
  async disconnectUser(userId: string, reason?: string): Promise<void> {
    assertBuiltinsIntact()
    requireUserId('disconnectUser', userId)
    const server = this.server
    // The message names no user: an id can identify a person.
    const refusal = (error: unknown): Error =>
      unavailableError(
        REALTIME_ERROR_CODES.TRANSPORT_UNAVAILABLE,
        WebSocketTransport.name,
        `the revocation of a user's connections could not be sent`,
        error
      )
    if (!server) throw refusal(new Error('server not attached'))
    try {
      for (const { connectionId } of this.connections.byUser(userId, 'websocket'))
        this.close(connectionId, reason)
      server.in(`${ROOM_PREFIXES.USER}:${userId}`).disconnectSockets(true)
    } catch (error) {
      throw refusal(error)
    }
  }

  /** Close the socket of this node, if it holds one, noting why for its `onDisconnect`. */
  private close(connectionId: string, reason: string | undefined): void {
    const socket = this.localSockets()?.get(connectionId)
    if (!socket) return
    const record = this.connections.get(connectionId)
    if (record) this.revokedWith.set(record, reason)
    socket.disconnect(true)
  }

  /**
   * Take a place for a connection before it is authenticated.
   *
   * @throws ConnectionLimitError when the instance already holds `maxConnections`.
   */
  admit(): AdmissionTicket {
    return this.admission?.admit() ?? UNBOUNDED_TICKET
  }

  /**
   * Evict the user's oldest WebSocket connections (FIFO) when over
   * `websocket.maxConnectionsPerUser`, which is {@link DEFAULT_WS_MAX_CONNECTIONS_PER_USER} when
   * unset and unbounded when `0`. Emits `REALTIME_TOO_MANY_CONNECTIONS`
   * as the disconnect reason — never rejects the new connection with HTTP 429.
   */
  private async evictBeyondLimit(userId: string): Promise<void> {
    const max = this.options.websocket?.maxConnectionsPerUser ?? DEFAULT_WS_MAX_CONNECTIONS_PER_USER
    if (max <= 0) return

    let userConnections = this.connections.byUser(userId, 'websocket')
    while (userConnections.length > max) {
      const oldest = userConnections.reduce((a, b) => (a.connectedAt <= b.connectedAt ? a : b))
      this.tally?.evicted('per_user_cap')
      await shielded(
        this.disconnect(oldest.connectionId, REALTIME_ERROR_CODES.TOO_MANY_CONNECTIONS)
      )
      await shielded(
        this.unregisterSocket(oldest.connectionId, REALTIME_ERROR_CODES.TOO_MANY_CONNECTIONS)
      )
      userConnections = this.connections.byUser(userId, 'websocket')
    }
  }
}
