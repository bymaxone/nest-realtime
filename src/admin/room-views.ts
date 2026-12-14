/**
 * @fileoverview The rooms of this instance, for the platform and for one tenant.
 * @layer infrastructure
 */
import { ROOM_PREFIXES } from '@bymax-one/nest-realtime/internal'
import type { RealtimeReads } from './admin-reads'
import type { RoomKind, RoomView } from './admin.interface'

/** The start of the room of one user. */
const USER_ROOM = `${ROOM_PREFIXES.USER}:`

/** The start of the room of one tenant. */
const TENANT_ROOM = `${ROOM_PREFIXES.TENANT}:`

/** What a room is named after, by its prefix. */
export function roomKind(roomId: string): RoomKind {
  if (roomId.startsWith(USER_ROOM)) return 'user'
  return roomId.startsWith(TENANT_ROOM) ? 'tenant' : 'application'
}

/** A room as the platform sees it: every connection of this instance in it. */
export function platformRoom(reads: RealtimeReads, roomId: string): RoomView {
  return { roomId, kind: roomKind(roomId), members: reads.roomSize(roomId) }
}

/**
 * A room as one tenant sees it, or `undefined` when the room is not the tenant's to see.
 *
 * A user's or a tenant's own room is counted from the connection index, and only the tenant's
 * connections are counted, so a user connected under two tenants shows each one its own. A room the
 * application named is the tenant's only when every member here is: one that is shared with another
 * tenant, or with a connection that has none, is not shown at all.
 *
 * @param reads - The reads of the running library.
 * @param roomId - The room.
 * @param tenantId - The tenant of the request.
 */
export function tenantRoom(
  reads: RealtimeReads,
  roomId: string,
  tenantId: string
): RoomView | undefined {
  const kind = roomKind(roomId)
  if (kind === 'tenant') {
    if (roomId !== `${TENANT_ROOM}${tenantId}`) return undefined
    return { roomId, kind, members: reads.countByTenant(tenantId) }
  }
  if (kind === 'user') {
    const held = reads.connectionsOfUser(roomId.slice(USER_ROOM.length))
    return { roomId, kind, members: held.filter((record) => record.tenantId === tenantId).length }
  }
  const members = reads.roomMembers(roomId)
  const isOwn = members.every((id) => reads.connection(id)?.tenantId === tenantId)
  return isOwn ? { roomId, kind, members: members.length } : undefined
}

/** Every room one tenant sees: those its connections are in that hold nothing of anyone else. */
export function tenantRooms(reads: RealtimeReads, tenantId: string): RoomView[] {
  const names = new Set(
    reads.connectionsOfTenant(tenantId).flatMap((record) => reads.roomsOf(record.connectionId))
  )
  return [...names]
    .map((roomId) => tenantRoom(reads, roomId, tenantId))
    .filter((view): view is RoomView => view !== undefined && view.members > 0)
}
