/**
 * @fileoverview The one place the admin subpath touches the running library.
 * @layer infrastructure
 *
 * The registries, the realtime service and the bus can all change something. Nothing else in this
 * subpath names them, and here each is only read: `check:admin-readonly` holds both. A registry
 * record holds the connection's stream, so only a copy of what the views show leaves this file.
 */
import { Inject, Injectable } from '@nestjs/common'
import {
  ConnectionRegistry,
  InMemoryPubSub,
  REALTIME_PUBSUB_TOKEN,
  RealtimeService,
  RoomRegistry
} from '@bymax-one/nest-realtime/internal'
import type { ConnectionRecord, IRealtimePubSub } from '@bymax-one/nest-realtime/internal'
import type { AdminTransport } from './admin.interface'

/** What the subpath reads of a connection: no stream, no teardown signal, no authentication. */
export type ConnectionFacts = Readonly<
  Pick<
    ConnectionRecord,
    'connectionId' | 'userId' | 'tenantId' | 'transport' | 'ip' | 'userAgent' | 'connectedAt'
  >
>

/** A record copied field by field. */
function facts(record: ConnectionRecord): ConnectionFacts {
  return {
    connectionId: record.connectionId,
    userId: record.userId,
    tenantId: record.tenantId,
    transport: record.transport,
    ip: record.ip,
    userAgent: record.userAgent,
    connectedAt: new Date(record.connectedAt)
  }
}

/** Reads of the connection and room registries, and of the state of the bus. */
@Injectable()
export class RealtimeReads {
  constructor(
    @Inject(ConnectionRegistry) private readonly registry: ConnectionRegistry,
    @Inject(RoomRegistry) private readonly roomIndex: RoomRegistry,
    @Inject(RealtimeService) private readonly service: RealtimeService,
    @Inject(REALTIME_PUBSUB_TOKEN) private readonly bus: IRealtimePubSub
  ) {}

  /** Open connections on this instance. */
  countConnections(): number {
    return this.registry.count()
  }

  /** Open connections of one transport. */
  countByTransport(transport: AdminTransport): number {
    return this.registry.countByTransport(transport)
  }

  /** Open connections of one tenant. */
  countByTenant(tenantId: string): number {
    return this.registry.countByTenant(tenantId)
  }

  /** Distinct users with a connection. */
  countUsers(): number {
    return this.registry.countUsers()
  }

  /** One connection, or `undefined`. */
  connection(connectionId: string): ConnectionFacts | undefined {
    const record = this.registry.get(connectionId)
    return record === undefined ? undefined : facts(record)
  }

  /** The connections of one tenant, of one transport when given. */
  connectionsOfTenant(tenantId: string, transport?: AdminTransport): ConnectionFacts[] {
    return this.registry.byTenant(tenantId, transport).map(facts)
  }

  /** The connections of one user, across tenants. */
  connectionsOfUser(userId: string): ConnectionFacts[] {
    return this.registry.byUser(userId).map(facts)
  }

  /** Every room with a member on this instance. */
  roomNames(): readonly string[] {
    return this.roomIndex.list()
  }

  /** Connections of this instance in a room. */
  roomSize(roomId: string): number {
    return this.roomIndex.size(roomId)
  }

  /** The connection ids in a room. */
  roomMembers(roomId: string): readonly string[] {
    return this.roomIndex.members(roomId)
  }

  /** The rooms a connection is in. */
  roomsOf(connectionId: string): readonly string[] {
    return this.roomIndex.roomsOf(connectionId)
  }

  /** Rooms the application named that have a member here. */
  countApplicationRooms(): number {
    return this.roomIndex.countApplicationRooms()
  }

  /** Whether the bus subscription is up. */
  isPubSubReady(): boolean {
    return this.service.isPubSubReady()
  }

  /** Whether the bus reaches other instances. */
  isPubSubDistributed(): boolean {
    return !(this.bus instanceof InMemoryPubSub)
  }
}
