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
 * A room as one tenant sees it: its own connections in it, and nobody else's.
 *
 * A room that holds only others answers as an empty one does, so no answer tells a tenant whether
 * another tenant, or one of its users, is connected. A user's or a tenant's own room is counted from
 * the connection index, so a user connected under two tenants shows each one its own.
 *
 * @param reads - The reads of the running library.
 * @param roomId - The room.
 * @param tenantId - The tenant of the request.
 */
export function tenantRoom(reads: RealtimeReads, roomId: string, tenantId: string): RoomView {
  const kind = roomKind(roomId)
  if (kind === 'tenant') {
    const isOwn = roomId === `${TENANT_ROOM}${tenantId}`
    return { roomId, kind, members: isOwn ? reads.countByTenant(tenantId) : 0 }
  }
  const held =
    kind === 'user'
      ? reads.connectionsOfUser(roomId.slice(USER_ROOM.length))
      : reads.roomMembers(roomId).map((id) => reads.connection(id))
  return { roomId, kind, members: held.filter((record) => record?.tenantId === tenantId).length }
}

/** Every room with a connection of one tenant, among those its connections are in. */
export function tenantRooms(reads: RealtimeReads, tenantId: string): RoomView[] {
  const names = new Set(
    reads.connectionsOfTenant(tenantId).flatMap((record) => reads.roomsOf(record.connectionId))
  )
  return [...names]
    .map((roomId) => tenantRoom(reads, roomId, tenantId))
    .filter((view) => view.members > 0)
}
