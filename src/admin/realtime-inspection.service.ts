/**
 * @fileoverview What the library holds, answered to an application's own admin controllers.
 * @layer services
 *
 * Nothing here changes a connection or a room. It does not authorize anybody, so the application
 * puts its guard in front, and takes `tenantId` from the authenticated principal.
 */
import { Inject, Injectable, Optional } from '@nestjs/common'
import {
  DEFAULT_HOOK_TIMEOUT_MS,
  DEFAULT_MAX_CONNECTIONS,
  REALTIME_ERROR_CODES,
  REALTIME_INSTANCE_ID_TOKEN,
  REALTIME_OPTIONS_TOKEN,
  hostMethod,
  unavailableError
} from '@bymax-one/nest-realtime/internal'
import type { BymaxRealtimeModuleOptions } from '@bymax-one/nest-realtime/internal'
import { REALTIME_ADMIN_AUDIT, REALTIME_ADMIN_OPTIONS_TOKEN } from './admin-options'
import type { ResolvedAdminOptions } from './admin-options'
import type {
  AdminPage,
  ClusterInstance,
  ClusterSummary,
  ConnectionTotals,
  ConnectionView,
  GetRoomParams,
  GetRoomPlatformParams,
  InstanceSummary,
  ListConnectionsParams,
  ListRoomsParams,
  ListRoomsPlatformParams,
  RealtimeAdminConfig,
  RoomView,
  TenantParams,
  TenantSummary
} from './admin.interface'
import { RealtimeReads } from './admin-reads'
import { connectionView } from './connection-view'
import { compareKeys, decodeCursor, pageAfter, ROOM_KEY_SHAPE, roomKey } from './cursor'
import { describeConfig } from './describe-config'
import {
  identifier,
  optionalIdentifier,
  pageLimit,
  parameters,
  prefixFilter,
  roomName,
  transportFilter
} from './request-validation'
import { platformRoom, tenantRoom, tenantRooms } from './room-views'
import { SnapshotStore } from './snapshot-store'
import type { StoredSnapshot } from './snapshot-store'

/** The sum of each part of the connection totals. */
function summed(totals: readonly ConnectionTotals[]): ConnectionTotals {
  return totals.reduce(
    (sum, part) => ({
      total: sum.total + part.total,
      sse: sum.sse + part.sse,
      websocket: sum.websocket + part.websocket
    }),
    { total: 0, sse: 0, websocket: 0 }
  )
}

/** Read-only figures and listings of the running library. */
@Injectable()
export class RealtimeInspectionService {
  private readonly since = Date.now()
  private readonly store: SnapshotStore | undefined

  constructor(
    @Inject(RealtimeReads) private readonly reads: RealtimeReads,
    @Inject(REALTIME_OPTIONS_TOKEN) private readonly options: BymaxRealtimeModuleOptions,
    @Inject(REALTIME_INSTANCE_ID_TOKEN) private readonly instanceId: string,
    @Inject(REALTIME_ADMIN_OPTIONS_TOKEN) private readonly adminOptions: ResolvedAdminOptions,
    @Optional() @Inject(REALTIME_ADMIN_AUDIT) private readonly auditSink?: object
  ) {
    const { snapshots } = adminOptions
    this.store =
      snapshots === undefined
        ? undefined
        : new SnapshotStore(snapshots, options.hookTimeoutMs ?? DEFAULT_HOOK_TIMEOUT_MS)
  }

  /** The configuration in effect, with no secret in it. */
  describeConfig(): RealtimeAdminConfig {
    return describeConfig({
      options: this.options,
      instanceId: this.instanceId,
      isPubSubDistributed: this.reads.isPubSubDistributed(),
      isPubSubReady: this.reads.isPubSubReady(),
      snapshotIntervalMs: this.adminOptions.snapshots?.intervalMs ?? null,
      testEmit: {
        isConfigured: hostMethod(this.auditSink, 'record') !== undefined,
        isBroadcastAllowed: this.adminOptions.testEmit.isBroadcastAllowed
      },
      maxPayloadBytes: this.adminOptions.testEmit.maxPayloadBytes
    })
  }

  /** What this instance holds, in time that does not grow with the number of connections. */
  getInstanceSummary(): InstanceSummary {
    const used = this.reads.countConnections()
    return {
      scope: 'instance',
      instanceId: this.instanceId,
      connections: {
        total: used,
        sse: this.reads.countByTransport('sse'),
        websocket: this.reads.countByTransport('websocket')
      },
      users: this.reads.countUsers(),
      rooms: this.reads.countApplicationRooms(),
      roomsScope: 'instance',
      capacity: {
        maxConnections: this.options.maxConnections ?? DEFAULT_MAX_CONNECTIONS,
        used
      },
      since: this.since
    }
  }

  /**
   * Every instance's figures added up, or this instance's alone when no snapshot store is configured.
   *
   * @throws ServiceUnavailableException `REALTIME_ADMIN_STORE_UNAVAILABLE` when the store could not be read.
   */
  async getClusterSummary(): Promise<ClusterSummary> {
    const now = Date.now()
    const self = this.snapshot(now)
    if (this.store === undefined) {
      return {
        scope: 'instance',
        isComplete: true,
        skipped: 0,
        instances: [{ ...self, isSelf: true }],
        connections: self.connections,
        users: self.users,
        roomsScope: 'instance'
      }
    }
    const { live, skipped } = await this.readStore(this.store, now)
    const instances: ClusterInstance[] = [
      { ...self, isSelf: true },
      ...live
        .filter((other) => other.instanceId !== this.instanceId)
        .map((other) => ({ ...other, isSelf: false }))
    ].sort((left, right) => compareKeys([left.instanceId], [right.instanceId]))
    return {
      scope: 'cluster',
      isComplete: skipped === 0,
      skipped,
      instances,
      connections: summed(instances.map((instance) => instance.connections)),
      users: null,
      roomsScope: 'instance'
    }
  }

  /** This instance's figures as they are reported to the snapshot store. */
  snapshot(at: number): StoredSnapshot {
    const { instanceId, connections, users, rooms } = this.getInstanceSummary()
    return { instanceId, connections, users, rooms, at }
  }

  /** One tenant's connections on this instance. */
  getTenantSummary(params: TenantParams): TenantSummary {
    const tenantId = identifier(parameters(params)('tenantId'), 'tenantId')
    const held = this.reads.connectionsOfTenant(tenantId)
    const sse = held.filter((record) => record.transport === 'sse').length
    return {
      tenantId,
      connections: { sse, websocket: held.length - sse },
      users: new Set(held.map((record) => record.userId)).size,
      scope: 'instance'
    }
  }

  /** One tenant's connections on this instance, oldest first. */
  listConnections(params: ListConnectionsParams): AdminPage<ConnectionView> {
    const read = parameters(params)
    const tenantId = identifier(read('tenantId'), 'tenantId')
    const transport = transportFilter(read('transport'))
    const userId = optionalIdentifier(read('userId'), 'userId')
    const limit = pageLimit(read('limit'))
    const scope = ['listConnections', tenantId, transport ?? null, userId ?? null]
    const after = decodeCursor(read('cursor'), scope, ['number', 'string'])
    const held = this.reads
      .connectionsOfTenant(tenantId, transport)
      .filter((record) => userId === undefined || record.userId === userId)
    const page = pageAfter(
      held,
      (record) => [record.connectedAt.getTime(), record.connectionId],
      after,
      limit,
      scope
    )
    return {
      items: page.items.map((record) =>
        connectionView(record, this.reads.roomsOf(record.connectionId).length)
      ),
      nextCursor: page.nextCursor,
      scope: 'instance'
    }
  }

  /** The rooms of this instance that the tenant's connections are in, as that tenant sees them. */
  listRooms(params: ListRoomsParams): AdminPage<RoomView> {
    const read = parameters(params)
    const tenantId = identifier(read('tenantId'), 'tenantId')
    const limit = pageLimit(read('limit'))
    const scope = ['listRooms', tenantId]
    const after = decodeCursor(read('cursor'), scope, ROOM_KEY_SHAPE)
    const views = tenantRooms(this.reads, tenantId)
    return {
      ...pageAfter(views, (view) => roomKey(view.roomId), after, limit, scope),
      scope: 'instance'
    }
  }

  /** Every room of this instance, across tenants. For the platform's own operators. */
  listRoomsPlatform(params: ListRoomsPlatformParams): AdminPage<RoomView> {
    const read = parameters(params)
    const prefix = prefixFilter(read('prefix'))
    const limit = pageLimit(read('limit'))
    const scope = ['listRoomsPlatform', prefix ?? null]
    const after = decodeCursor(read('cursor'), scope, ROOM_KEY_SHAPE)
    const names = this.reads
      .roomNames()
      .filter((name) => prefix === undefined || name.startsWith(prefix))
    const page = pageAfter(names, roomKey, after, limit, scope)
    return {
      items: page.items.map((name) => platformRoom(this.reads, name)),
      nextCursor: page.nextCursor,
      scope: 'instance'
    }
  }

  /**
   * One room as a tenant sees it: the number of its own connections there. A room holding only
   * others answers `0`, as an empty one does.
   *
   * @throws HttpException `REALTIME_ADMIN_INVALID_REQUEST` when a parameter is not accepted,
   *   including a `tenantId` that is missing.
   */
  getRoom(params: GetRoomParams): RoomView {
    const read = parameters(params)
    const roomId = roomName(read('roomId'))
    return tenantRoom(this.reads, roomId, identifier(read('tenantId'), 'tenantId'))
  }

  /**
   * One room of this instance across every tenant; a room nobody is in has no members.
   *
   * @throws HttpException `REALTIME_ADMIN_INVALID_REQUEST` when the `roomId` is not accepted.
   */
  getRoomPlatform(params: GetRoomPlatformParams): RoomView {
    return platformRoom(this.reads, roomName(parameters(params)('roomId')))
  }

  private async readStore(store: SnapshotStore, now: number) {
    try {
      return await store.read(now)
    } catch (error) {
      throw unavailableError(
        REALTIME_ERROR_CODES.ADMIN_STORE_UNAVAILABLE,
        'RealtimeInspectionService',
        'the snapshot store could not be read',
        error
      )
    }
  }
}
