/**
 * @fileoverview One connection as the admin subpath shows it, built field by field.
 * @layer utils
 */
import type { ConnectionRecord } from '@bymax-one/nest-realtime/internal'
import { MAX_USER_AGENT_LENGTH } from './admin.constants'
import type { ConnectionView } from './admin.interface'
import { maskIp } from './mask-ip'

/** The first 200 characters, not ending on half of a surrogate pair. */
function truncated(userAgent: string): string {
  const cut = userAgent.slice(0, MAX_USER_AGENT_LENGTH)
  return /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut
}

/**
 * The view of a registry record. Fields are copied by name, so that what the record holds about the
 * authentication (roles, metadata, the raw address) cannot reach a response by being added to it.
 *
 * @param record - The registry's record.
 * @param rooms - How many rooms the connection is in.
 */
export function connectionView(record: ConnectionRecord, rooms: number): ConnectionView {
  return {
    connectionId: record.connectionId,
    userId: record.userId,
    tenantId: record.tenantId ?? null,
    transport: record.transport,
    connectedAt: record.connectedAt.toISOString(),
    maskedIp: maskIp(record.ip),
    userAgent: record.userAgent === undefined ? null : truncated(record.userAgent),
    rooms
  }
}
