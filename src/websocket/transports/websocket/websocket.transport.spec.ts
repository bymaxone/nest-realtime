/**
 * @fileoverview Unit tests for WebSocketTransport — all emit, join, leave, disconnect, register paths.
 * @layer transport
 */
import 'reflect-metadata'
import { Logger } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import type { TestingModule } from '@nestjs/testing'
import {
  AuthenticationGate,
  ConnectionRegistry,
  RoomRegistry,
  REALTIME_AUTHENTICATOR_TOKEN,
  REALTIME_HOOKS_TOKEN,
  REALTIME_OPTIONS_TOKEN
} from '@bymax-one/nest-realtime/internal'
import type {
  AuthenticationResult,
  IConnectionLifecycleHooks,
  BymaxRealtimeModuleOptions
} from '@bymax-one/nest-realtime/internal'
import { expectGenericServiceUnavailable } from '../../../../test/fixtures/service-unavailable'
import { WebSocketTransport } from './websocket.transport'

/** Minimal mocked socket.io Socket. */
function makeSocket(id = 'sock-1') {
  return {
    id,
    handshake: {
      address: '127.0.0.1',
      headers: { 'user-agent': 'test' }
    },
    join: jest.fn().mockResolvedValue(undefined),
    leave: jest.fn().mockResolvedValue(undefined),
    disconnect: jest.fn()
  }
}

/** Minimal mocked socket.io Server — `.sockets` is the root Namespace. */
function makeServer(sockets: Map<string, ReturnType<typeof makeSocket>> = new Map()) {
  const toChain = { emit: jest.fn() }
  const inChain = { disconnectSockets: jest.fn() }
  return {
    to: jest.fn().mockReturnValue(toChain),
    in: jest.fn().mockReturnValue(inChain),
    emit: jest.fn(),
    sockets: { sockets },
    _toChain: toChain,
    _inChain: inChain
  }
}

/**
 * Minimal mocked socket.io Namespace — the shape wired when `websocket.namespace`
 * is set. Unlike a Server, its `.sockets` IS the socket map (a `Map`), so the
 * transport's `localSockets()` indirection must resolve it directly.
 */
function makeNamespaceServer(sockets: Map<string, ReturnType<typeof makeSocket>> = new Map()) {
  const toChain = { emit: jest.fn() }
  const inChain = { disconnectSockets: jest.fn() }
  return {
    to: jest.fn().mockReturnValue(toChain),
    in: jest.fn().mockReturnValue(inChain),
    emit: jest.fn(),
    sockets,
    _toChain: toChain,
    _inChain: inChain
  }
}

const authenticatorMock = { authenticate: jest.fn().mockResolvedValue(null) }

describe('WebSocketTransport', () => {
  let transport: WebSocketTransport
  let connectionRegistry: ConnectionRegistry
  let roomRegistry: RoomRegistry
  let hooks: jest.Mocked<IConnectionLifecycleHooks>

  const auth: AuthenticationResult = {
    userId: 'u-1',
    tenantId: 'tenant-1',
    roles: ['user']
  }

  /** Build the test module with optional module options override. */
  async function buildModule(
    opts: Partial<BymaxRealtimeModuleOptions> = {}
  ): Promise<TestingModule> {
    hooks = {
      onConnect: jest.fn().mockResolvedValue(undefined),
      onDisconnect: jest.fn().mockResolvedValue(undefined)
    }
    return Test.createTestingModule({
      providers: [
        WebSocketTransport,
        ConnectionRegistry,
        RoomRegistry,
        AuthenticationGate,
        { provide: REALTIME_AUTHENTICATOR_TOKEN, useValue: authenticatorMock },
        { provide: REALTIME_HOOKS_TOKEN, useValue: hooks },
        { provide: REALTIME_OPTIONS_TOKEN, useValue: opts }
      ]
    }).compile()
  }

  beforeEach(async () => {
    const module = await buildModule()
    transport = module.get(WebSocketTransport)
    connectionRegistry = module.get(ConnectionRegistry)
    roomRegistry = module.get(RoomRegistry)
  })

  it('has kind === websocket', () => {
    // Transport identifier must be websocket (spec §5.1).
    expect(transport.kind).toBe('websocket')
  })

  it('refuses handshakes only from beforeApplicationShutdown on', async () => {
    // The gateway reads this to refuse a handshake that arrives while the application closes.
    expect(transport.shuttingDown).toBe(false)
    await transport.beforeApplicationShutdown()
    expect(transport.shuttingDown).toBe(true)
  })

  it('refuses handshakes from onModuleDestroy on, the first hook Nest runs on close', () => {
    // Nest runs it before any beforeApplicationShutdown, including a slow one in the host's root module.
    expect(transport.shuttingDown).toBe(false)
    transport.onModuleDestroy()
    expect(transport.shuttingDown).toBe(true)
  })

  it('setServer logs the wiring message', () => {
    const logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined)
    try {
      const server = makeServer()
      transport.setServer(server as never)
      expect(logSpy).toHaveBeenCalledWith('Socket.IO server wired to WebSocketTransport')
    } finally {
      logSpy.mockRestore()
    }
  })

  it('authenticate() asks the authenticator through the gate', async () => {
    // The gateway calls authenticate() on the transport, which keeps it from injecting the token.
    const context = { transport: 'websocket' } as never

    await expect(transport.authenticate(context)).resolves.toBeNull()

    expect(authenticatorMock.authenticate).toHaveBeenCalledWith(context, {
      signal: expect.any(AbortSignal)
    })
  })

  it('emitToUser is a safe no-op when server is unset', async () => {
    // Emits before setServer must not throw.
    await expect(transport.emitToUser('u-1', 'evt', {})).resolves.toBeUndefined()
  })

  it('logs once that emits are dropped until the server is attached', async () => {
    // An emit before the gateway attaches resolves and delivers nothing; that is said once per
    // transport, not once per emit, and the code names the cause.
    const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    try {
      await transport.emitToUser('u-1', 'evt', {})
      await transport.broadcast('evt', {})
      await transport.emitToRoom('room:r', 'evt', {})
      expect(warnSpy).toHaveBeenCalledTimes(1)
      expect(warnSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          message:
            'no WebSocket server is attached yet, so emits are dropped until the gateway initialises'
        })
      )
    } finally {
      warnSpy.mockRestore()
    }
  })

  // The one warning names the operation that hit the unattached transport first.
  it.each([
    ['emitToUser', (t: WebSocketTransport) => t.emitToUser('u-1', 'evt', {})],
    ['emitToTenant', (t: WebSocketTransport) => t.emitToTenant('t-1', 'evt', {})],
    [
      'emitToTenantUser',
      (t: WebSocketTransport) =>
        t.emitReporting({ kind: 'tenant-user', tenantId: 't-1', userId: 'u-1' }, 'evt', {})
    ],
    ['emitToRoom', (t: WebSocketTransport) => t.emitToRoom('room:r', 'evt', {})],
    ['broadcast', (t: WebSocketTransport) => t.broadcast('evt', {})]
  ])('names %s in the unattached warning', async (op, call) => {
    const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    try {
      await call(transport)
      expect(warnSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'REALTIME_SERVER_NOT_ATTACHED',
          op,
          message:
            'no WebSocket server is attached yet, so emits are dropped until the gateway initialises'
        })
      )
    } finally {
      warnSpy.mockRestore()
    }
  })

  it('emitToUser calls server.to(user:{id}).emit(event, data)', async () => {
    // emitToUser targets the user:{userId} room.
    const server = makeServer()
    transport.setServer(server as never)
    await transport.emitToUser('u-1', 'my-event', { ok: true })
    expect(server.to).toHaveBeenCalledWith('user:u-1')
    expect(server._toChain.emit).toHaveBeenCalledWith('my-event', { ok: true })
  })

  it('emitToTenant calls server.to(tenant:{id}).emit(event, data)', async () => {
    // emitToTenant targets the tenant:{tenantId} room.
    const server = makeServer()
    transport.setServer(server as never)
    await transport.emitToTenant('t-1', 'evt', 42)
    expect(server.to).toHaveBeenCalledWith('tenant:t-1')
    expect(server._toChain.emit).toHaveBeenCalledWith('evt', 42)
  })

  it('emitToRoom calls server.to(roomId).emit(event, data)', async () => {
    // emitToRoom targets the specified arbitrary room.
    const server = makeServer()
    transport.setServer(server as never)
    await transport.emitToRoom('custom:room', 'evt', null)
    expect(server.to).toHaveBeenCalledWith('custom:room')
    expect(server._toChain.emit).toHaveBeenCalledWith('evt', null)
  })

  it('broadcast calls server.emit(event, data)', async () => {
    // broadcast sends to all connected clients.
    const server = makeServer()
    transport.setServer(server as never)
    await transport.broadcast('global', { msg: 'hi' })
    expect(server.emit).toHaveBeenCalledWith('global', { msg: 'hi' })
  })

  it('registerSocket adds to ConnectionRegistry and auto-joins canonical rooms', async () => {
    // registerSocket stores the record and joins user:{id} + tenant:{id}.
    const socket = makeSocket()
    const server = makeServer()
    transport.setServer(server as never)
    await transport.registerSocket(socket as never, auth)

    const record = connectionRegistry.get('sock-1')
    expect(record).toBeDefined()
    expect(record?.userId).toBe('u-1')
    expect(record?.transport).toBe('websocket')
    expect(record?.subject).toBeNull()
    expect(socket.join).toHaveBeenCalledWith('user:u-1')
    expect(socket.join).toHaveBeenCalledWith('tenant:tenant-1')
  })

  it('registerSocket joins the rooms the authenticator returned, in the socket and the registry', async () => {
    // Joined before onConnect, so a host never has to scope the socket from its hook.
    const socket = makeSocket()
    await transport.registerSocket(socket as never, { ...auth, rooms: ['workspace:w1', 'b'] })
    expect(socket.join).toHaveBeenCalledWith('workspace:w1')
    expect(socket.join).toHaveBeenCalledWith('b')
    expect(roomRegistry.roomsOf('sock-1')).toEqual(
      expect.arrayContaining(['workspace:w1', 'b', 'user:u-1', 'tenant:tenant-1'])
    )
    expect(connectionRegistry.get('sock-1')?.originalAuth.rooms).toEqual(['workspace:w1', 'b'])
  })

  // Scenario: an authenticator that names no room, for a user with a tenant. Expected: the registry holds the user and
  // tenant rooms, and the socket also joins its two internal rooms. Why: the internal rooms address delivery and
  // revocation, so no listing of rooms may show them.
  it('registerSocket joins no extra room when the authenticator returned none', async () => {
    const socket = makeSocket()
    await transport.registerSocket(socket as never, auth)
    expect(roomRegistry.roomsOf('sock-1')).toHaveLength(2)
    expect(socket.join).toHaveBeenCalledTimes(4)
  })

  // Scenario: a user without a tenant. Expected: no tenant-user room is joined. Why: the room is what a tenant-scoped
  // emit aims at, and a connection that belongs to no tenant must not be reachable by one.
  it('registerSocket joins no tenant-user room for a user without a tenant', async () => {
    const socket = makeSocket()
    await transport.registerSocket(socket as never, { userId: 'u-1' })
    expect(socket.join.mock.calls.map(([room]) => room)).toEqual(['user:u-1', 'connection:sock-1'])
  })

  // Scenario: a user with a tenant, then an emit aimed at that pair. Expected: the emit goes to the room the socket
  // joined, which has the reserved prefix, and another tenant with the same user id has another room.
  it('delivers a tenant-user emit to the room that pair joined, and only that pair', async () => {
    const socket = makeSocket()
    const server = makeServer()
    transport.setServer(server as never)
    await transport.registerSocket(socket as never, auth)
    const joined = socket.join.mock.calls
      .map(([room]) => room as string)
      .filter((room) => room.startsWith('connection:tenant-user:'))

    await transport.emitReporting(
      { kind: 'tenant-user', tenantId: 'tenant-1', userId: 'u-1' },
      'a.b',
      {}
    )
    await transport.emitReporting(
      { kind: 'tenant-user', tenantId: 'tenant-2', userId: 'u-1' },
      'a.b',
      {}
    )

    expect(joined).toHaveLength(1)
    expect(server.to.mock.calls.map(([room]) => room)).toEqual([
      joined[0],
      expect.stringMatching(/^connection:tenant-user:[0-9a-f]{64}$/)
    ])
    expect(server.to.mock.calls[1]?.[0]).not.toBe(joined[0])
  })

  // Scenario: two tenant ids that differ only in a lone UTF-16 surrogate, which a UTF-8 reading would replace with
  // one and the same character. Expected: an emit for one of them goes to another room than the one the other's
  // socket joined. Why: the two are different tenants, and one must not reach the other's sockets.
  it('keeps the tenant-user rooms of two tenant ids apart when they differ by a lone surrogate', async () => {
    const socket = makeSocket()
    const server = makeServer()
    transport.setServer(server as never)
    await transport.registerSocket(socket as never, { userId: 'u-1', tenantId: 't-\ud800' })

    await transport.emitReporting(
      { kind: 'tenant-user', tenantId: 't-\ud801', userId: 'u-1' },
      'a.b',
      {}
    )

    const joined = socket.join.mock.calls.map(([room]) => room as string)
    expect(joined).not.toContain(server.to.mock.calls[0]?.[0])
  })

  it('registerSocket joins the per-connection room for cross-node revocation', async () => {
    // Each socket joins connection:{id} so disconnect() can target it via the adapter.
    const socket = makeSocket()
    await transport.registerSocket(socket as never, auth)
    expect(socket.join).toHaveBeenCalledWith('connection:sock-1')
  })

  it('registerSocket fires hooks.onConnect', async () => {
    // The onConnect lifecycle hook must be called after registration.
    const socket = makeSocket()
    await transport.registerSocket(socket as never, auth)
    expect(hooks.onConnect).toHaveBeenCalledTimes(1)
    expect(hooks.onConnect).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'u-1', transport: 'websocket' })
    )
  })

  it('registerSocket passes ip, userAgent, tenantId, and connectedAt to onConnect', async () => {
    const socket = makeSocket()
    await transport.registerSocket(socket as never, auth)
    expect(hooks.onConnect).toHaveBeenCalledWith(
      expect.objectContaining({
        ip: '127.0.0.1',
        userAgent: 'test',
        tenantId: 'tenant-1',
        connectedAt: expect.any(Date)
      })
    )
  })

  it('registerSocket passes the authenticated roles to onConnect', async () => {
    // The roles the authenticator produced must reach onConnect, which is the only
    // point that has a connectionId and knows the connection is new — so a host can
    // join role-scoped rooms there without re-deriving what the token already proved.
    const socket = makeSocket()
    await transport.registerSocket(socket as never, auth)
    expect(hooks.onConnect).toHaveBeenCalledWith(expect.objectContaining({ roles: ['user'] }))
  })

  it('registerSocket passes undefined roles to onConnect when the authenticator returns none', async () => {
    // undefined stays meaningful: an authenticator that produces no roles is not
    // the same as one that produces an empty list.
    const socket = makeSocket()
    await transport.registerSocket(socket as never, { userId: 'u-2' })
    expect(hooks.onConnect).toHaveBeenCalledWith(expect.objectContaining({ roles: undefined }))
  })

  it('registerSocket passes the authenticator metadata to onConnect', async () => {
    // The bag is carried verbatim from the handshake into the hook — it is the only
    // channel that survives the boundary, since authenticate() has no connectionId
    // and the hook has no access to the handshake headers.
    const socket = makeSocket()
    await transport.registerSocket(socket as never, {
      userId: 'u-3',
      metadata: { traceId: 'trace-1' }
    })
    expect(hooks.onConnect).toHaveBeenCalledWith(
      expect.objectContaining({ metadata: { traceId: 'trace-1' } })
    )
  })

  it('registerSocket passes undefined metadata to onConnect when the authenticator returns none', async () => {
    // undefined stays meaningful: no bag is not the same as an empty bag.
    const socket = makeSocket()
    await transport.registerSocket(socket as never, { userId: 'u-2' })
    expect(hooks.onConnect).toHaveBeenCalledWith(expect.objectContaining({ metadata: undefined }))
  })

  it('registerSocket skips tenant room when tenantId is absent', async () => {
    // No tenant room is joined when auth.tenantId is undefined.
    const socket = makeSocket()
    const noTenantAuth: AuthenticationResult = { userId: 'u-2' }
    await transport.registerSocket(socket as never, noTenantAuth)
    expect(socket.join).toHaveBeenCalledWith('user:u-2')
    expect(socket.join).not.toHaveBeenCalledWith(expect.stringContaining('tenant:'))
  })

  it('unregisterSocket removes from registry and fires onDisconnect', async () => {
    // unregisterSocket cleans up and fires the disconnect hook.
    const socket = makeSocket()
    await transport.registerSocket(socket as never, auth)
    await transport.unregisterSocket('sock-1', 'test-reason')

    expect(connectionRegistry.get('sock-1')).toBeUndefined()
    expect(hooks.onDisconnect).toHaveBeenCalledWith(
      expect.objectContaining({
        connectionId: 'sock-1',
        reason: 'test-reason',
        durationMs: expect.any(Number)
      })
    )
    const meta = (hooks.onDisconnect as jest.Mock).mock.calls[0]?.[0] as { durationMs: number }
    // durationMs must be an elapsed duration, not a timestamp sum (~3.5e12 ms).
    expect(meta.durationMs).toBeLessThan(60000)
  })

  it('unregisterSocket passes transport websocket to onDisconnect', async () => {
    const socket = makeSocket()
    await transport.registerSocket(socket as never, auth)
    await transport.unregisterSocket('sock-1', 'test-reason')
    expect(hooks.onDisconnect).toHaveBeenCalledWith(
      expect.objectContaining({ transport: 'websocket' })
    )
  })

  it('unregisterSocket passes the authenticated roles to onDisconnect', async () => {
    // onDisconnect reads the roles back off the stored record, so the snapshot
    // survives for the whole connection lifetime.
    const socket = makeSocket()
    await transport.registerSocket(socket as never, auth)
    await transport.unregisterSocket('sock-1', 'test-reason')
    expect(hooks.onDisconnect).toHaveBeenCalledWith(expect.objectContaining({ roles: ['user'] }))
  })

  it('unregisterSocket passes the authenticator metadata to onDisconnect', async () => {
    // onDisconnect reads the bag back off the stored record, so the snapshot
    // survives for the whole connection lifetime.
    const socket = makeSocket()
    await transport.registerSocket(socket as never, { ...auth, metadata: { traceId: 'trace-1' } })
    await transport.unregisterSocket('sock-1', 'test-reason')
    expect(hooks.onDisconnect).toHaveBeenCalledWith(
      expect.objectContaining({ metadata: { traceId: 'trace-1' } })
    )
  })

  it('unregisterSocket passes undefined metadata to onDisconnect when there is none', async () => {
    const socket = makeSocket()
    await transport.registerSocket(socket as never, auth)
    await transport.unregisterSocket('sock-1', 'test-reason')
    expect(hooks.onDisconnect).toHaveBeenCalledWith(
      expect.objectContaining({ metadata: undefined })
    )
  })

  it('unregisterSocket without reason omits reason from onDisconnect meta', async () => {
    // When no reason is provided, the disconnectMeta does not include reason.
    const socket = makeSocket()
    await transport.registerSocket(socket as never, auth)
    await transport.unregisterSocket('sock-1')
    expect(hooks.onDisconnect).toHaveBeenCalledWith(
      expect.not.objectContaining({ reason: expect.anything() })
    )
    const meta: unknown = jest.mocked(hooks.onDisconnect)?.mock.calls[0]?.[0]
    if (typeof meta !== 'object' || meta === null)
      throw new TypeError('onDisconnect was not called with a meta object')
    expect(Object.hasOwn(meta, 'reason')).toBe(false)
  })

  it('unregisterSocket is a no-op for unknown connectionId', async () => {
    // Unregistering a non-existent connection must not throw.
    await expect(transport.unregisterSocket('unknown', 'r')).resolves.toBeUndefined()
    expect(hooks.onDisconnect).not.toHaveBeenCalled()
  })

  it('joinRoom calls socket.join + RoomRegistry.join', async () => {
    // joinRoom updates both Socket.IO and the internal registry.
    const socket = makeSocket()
    const server = makeServer(new Map([['sock-1', socket]]))
    transport.setServer(server as never)
    await transport.registerSocket(socket as never, auth)
    socket.join.mockClear()

    await transport.joinRoom('sock-1', 'room:x')
    expect(socket.join).toHaveBeenCalledWith('room:x')
    expect(roomRegistry.roomsOf('sock-1')).toContain('room:x')
  })

  it('joinRoom is a no-op when socket not found', async () => {
    // Joining a room for an unknown socket must not throw.
    const server = makeServer()
    transport.setServer(server as never)
    await expect(transport.joinRoom('missing', 'room:x')).resolves.toBeUndefined()
  })

  it('joinRoom is a no-op when the server is unset', async () => {
    // Before setServer there is no socket map to resolve; it must not throw.
    await expect(transport.joinRoom('sock-1', 'room:x')).resolves.toBeUndefined()
    expect(roomRegistry.roomsOf('sock-1')).not.toContain('room:x')
  })

  it('leaveRoom calls socket.leave + RoomRegistry.leave', async () => {
    // leaveRoom updates both Socket.IO and the internal registry.
    const socket = makeSocket()
    const server = makeServer(new Map([['sock-1', socket]]))
    transport.setServer(server as never)
    await transport.registerSocket(socket as never, auth)
    await transport.joinRoom('sock-1', 'room:y')
    socket.leave.mockClear()

    await transport.leaveRoom('sock-1', 'room:y')
    expect(socket.leave).toHaveBeenCalledWith('room:y')
    expect(roomRegistry.roomsOf('sock-1')).not.toContain('room:y')
  })

  it('leaveRoom is a no-op when the server is unset', async () => {
    // Before setServer there is no socket map to resolve; it must not throw.
    await expect(transport.leaveRoom('sock-1', 'room:y')).resolves.toBeUndefined()
  })

  it('disconnect closes the local socket and broadcasts adapter-aware revocation', async () => {
    // A socket on this node is closed directly (fast path) AND disconnectSockets
    // is broadcast to connection:{id} so remote nodes revoke it too.
    const socket = makeSocket()
    const server = makeServer(new Map([['sock-1', socket]]))
    transport.setServer(server as never)

    await transport.disconnect('sock-1')
    expect(socket.disconnect).toHaveBeenCalledWith(true)
    expect(server.in).toHaveBeenCalledWith('connection:sock-1')
    expect(server._inChain.disconnectSockets).toHaveBeenCalledWith(true)
  })

  it('disconnect revokes cross-node even when the socket is not local', async () => {
    // No local socket → the adapter-aware disconnectSockets still fans out to the
    // node that holds the connection. The test fails if cross-node revocation is dropped.
    const server = makeServer()
    transport.setServer(server as never)
    await expect(transport.disconnect('remote-id')).resolves.toBeUndefined()
    expect(server.in).toHaveBeenCalledWith('connection:remote-id')
    expect(server._inChain.disconnectSockets).toHaveBeenCalledWith(true)
  })

  it('disconnect rejects with REALTIME_TRANSPORT_UNAVAILABLE when the server is unset', async () => {
    // Without a wired server the revocation cannot reach any connection, here or on another
    // node, so the caller is told instead of being answered with a success.
    const failure = await transport.disconnect('sock-1').catch((error: unknown) => error)
    expectGenericServiceUnavailable(failure)
    expect((failure as Error).message).toBe(
      '[WebSocketTransport] REALTIME_TRANSPORT_UNAVAILABLE: the WebSocket server is not attached, so sock-1 cannot be revoked (server not attached)'
    )
    expect(((failure as Error).cause as Error).message).toBe('server not attached')
  })

  it('disconnect rejects with REALTIME_TRANSPORT_UNAVAILABLE when the adapter throws', async () => {
    // A failure of the adapter-aware fan-out is the owner transport failing: it propagates.
    const server = makeServer()
    server._inChain.disconnectSockets.mockImplementation(() => {
      throw new Error('adapter down')
    })
    transport.setServer(server as never)
    const failure = await transport.disconnect('remote-id').catch((error: unknown) => error)
    expectGenericServiceUnavailable(failure)
    expect((failure as Error).message).toBe(
      '[WebSocketTransport] REALTIME_TRANSPORT_UNAVAILABLE: the revocation of remote-id could not be sent'
    )
    expect(((failure as Error).cause as Error).message).toBe('adapter down')
  })

  // Under a configured websocket.namespace the gateway is wired to a Namespace,
  // whose `.sockets` is the socket map directly (not `.sockets.sockets`).
  describe('namespace-shaped server (websocket.namespace)', () => {
    it('joinRoom resolves the socket from a Namespace server', async () => {
      const socket = makeSocket()
      const server = makeNamespaceServer(new Map([['sock-1', socket]]))
      transport.setServer(server as never)

      await transport.joinRoom('sock-1', 'room:ns')
      expect(socket.join).toHaveBeenCalledWith('room:ns')
      expect(roomRegistry.roomsOf('sock-1')).toContain('room:ns')
    })

    it('leaveRoom resolves the socket from a Namespace server', async () => {
      const socket = makeSocket()
      const server = makeNamespaceServer(new Map([['sock-1', socket]]))
      transport.setServer(server as never)
      await transport.joinRoom('sock-1', 'room:ns')
      socket.leave.mockClear()

      await transport.leaveRoom('sock-1', 'room:ns')
      expect(socket.leave).toHaveBeenCalledWith('room:ns')
      expect(roomRegistry.roomsOf('sock-1')).not.toContain('room:ns')
    })

    it('disconnect closes the local socket resolved from a Namespace server', async () => {
      const socket = makeSocket()
      const server = makeNamespaceServer(new Map([['sock-1', socket]]))
      transport.setServer(server as never)

      await transport.disconnect('sock-1')
      expect(socket.disconnect).toHaveBeenCalledWith(true)
      expect(server._inChain.disconnectSockets).toHaveBeenCalledWith(true)
    })
  })

  // Socket must be indexed by the user: room so user-scoped fan-out reaches it.
  it('registers the socket in the user: prefixed room registry entry', async () => {
    const socket = makeSocket('sock-r')
    await transport.registerSocket(socket as never, auth)
    expect(roomRegistry.roomsOf('sock-r')).toContain('user:u-1')
  })

  // When tenantId is present, the socket joins the tenant: room for tenant fan-out.
  it('registers the socket in the tenant: prefixed room registry entry when tenantId is present', async () => {
    const socket = makeSocket('sock-t')
    await transport.registerSocket(socket as never, auth)
    expect(roomRegistry.roomsOf('sock-t')).toContain('tenant:tenant-1')
  })

  // Without a tenantId, no tenant room entry must appear in the registry.
  it('does not create a tenant room registry entry when tenantId is absent', async () => {
    const socket = makeSocket('sock-nt')
    await transport.registerSocket(socket as never, { userId: 'u-2' })
    const rooms = roomRegistry.roomsOf('sock-nt')
    const tenantRooms = rooms.filter((r) => r.startsWith('tenant:'))
    expect(tenantRooms).toHaveLength(0)
  })
})
