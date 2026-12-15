/**
 * @fileoverview Reading and checking what a test emit was asked to do.
 * @layer utils
 *
 * The values are what a controller passed on from a request, so each is read as `unknown` and
 * checked. A refusal names the field and the rule, never the value.
 */
import {
  ADMISSION_ROOM_LIMITS,
  RESERVED_EVENT_NAMES,
  ROOM_PREFIXES,
  isArray,
  readHostKey
} from '@bymax-one/nest-realtime/internal'
import type { EmitAim } from '@bymax-one/nest-realtime/internal'
import { invalidRequest, limitExceeded } from './admin-errors'
import { MAX_ACTOR_ID_LENGTH, MAX_EVENT_NAME_LENGTH } from './admin.constants'
import type { AdminActor, AdminAuditTarget } from './admin.interface'
import { identifier, roomName } from './request-validation'

/** The characters a test event's name may be made of. */
const EVENT_NAME = /^[A-Za-z0-9_.:-]+$/

/** Names a server or a client treats as its own. */
const REFUSED_EVENT_NAMES: ReadonlySet<string> = new Set([
  ...Object.values(RESERVED_EVENT_NAMES),
  'message',
  'open',
  'ping',
  'connect',
  'connect_error',
  'disconnect',
  'disconnecting',
  'newListener',
  'removeListener'
])

/** Namespaces of the events the library names. */
const REFUSED_EVENT_PREFIXES: readonly string[] = ['connection:', 'room:', 'presence:']

/** A character that prints nothing or breaks a line. */
const UNPRINTABLE = /[\p{C}\p{Zl}\p{Zp}]/u

/** The serialized payload, and the copy of it that is sent. */
export interface TestPayload {
  readonly data: unknown
  readonly bytes: number
}

/**
 * The name of a test event.
 *
 * @param value - What was given.
 */
export function testEventName(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length > MAX_EVENT_NAME_LENGTH ||
    !EVENT_NAME.test(value) ||
    REFUSED_EVENT_NAMES.has(value) ||
    REFUSED_EVENT_PREFIXES.some((prefix) => value.startsWith(prefix))
  ) {
    throw invalidRequest(
      'event',
      `must be 1 to ${MAX_EVENT_NAME_LENGTH} characters of A-Z a-z 0-9 _ . : - and no reserved name`
    )
  }
  return value
}

/** An actor's `id` or `plane`. */
function actorText(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.trim() === '' ||
    value.length > MAX_ACTOR_ID_LENGTH ||
    UNPRINTABLE.test(value)
  ) {
    throw invalidRequest(
      'actor',
      `must have an id, and a plane if any, of 1 to ${MAX_ACTOR_ID_LENGTH} printable characters`
    )
  }
  return value
}

/**
 * The actor of an action, copied field by field: nothing else the object holds reaches the audit.
 *
 * @param value - What was given.
 */
export function auditActor(value: unknown): AdminActor {
  if (typeof value !== 'object' || value === null)
    throw invalidRequest('actor', 'must be an object')
  const id = actorText(readHostKey(value, 'id'))
  const plane = readHostKey(value, 'plane')
  const tenantId = readHostKey(value, 'tenantId')
  return {
    id,
    ...(plane === undefined ? {} : { plane: actorText(plane) }),
    ...(tenantId === undefined ? {} : { tenantId: identifier(tenantId, 'actor') })
  }
}

/**
 * The kind a target says it is, or `undefined` when there is none to read.
 *
 * @param target - What was given as the target.
 */
export function targetKind(target: unknown): unknown {
  if (typeof target !== 'object' || target === null || isArray(target)) return undefined
  return readHostKey(target, 'kind')
}

/** A key of a target whose kind was read, so it is an object. */
function targetKey(target: unknown, key: string): unknown {
  return readHostKey(target as object, key)
}

/**
 * Where a tenant-scoped call is aimed.
 *
 * @param target - What was given as the target.
 * @param tenantId - The tenant of the call.
 */
export function tenantAim(target: unknown, tenantId: string): EmitAim {
  const kind = targetKind(target)
  if (kind === 'tenant') return { kind, tenantId }
  if (kind === 'user') {
    const userId = identifier(targetKey(target, 'userId'), 'userId')
    return { kind: 'tenant-user', tenantId, userId }
  }
  throw invalidRequest('target', "must have the kind 'user' or 'tenant'")
}

/** A room a platform operator may aim at: none the library composes. */
function testRoom(value: unknown): string {
  const roomId = roomName(value)
  if (
    roomId.startsWith(`${ROOM_PREFIXES.USER}:`) ||
    roomId.startsWith(`${ROOM_PREFIXES.TENANT}:`)
  ) {
    throw invalidRequest(
      'roomId',
      `must be an application room of 1 to ${ADMISSION_ROOM_LIMITS.MAX_ROOM_NAME_LENGTH} characters`
    )
  }
  return roomId
}

/**
 * Where a platform call is aimed. Whether a broadcast is allowed at all is checked before this.
 *
 * @param target - What was given as the target.
 */
export function platformAim(target: unknown): EmitAim {
  const kind = targetKind(target)
  if (kind === 'user') {
    return { kind, userId: identifier(targetKey(target, 'userId'), 'userId') }
  }
  if (kind === 'tenant') {
    return { kind, tenantId: identifier(targetKey(target, 'tenantId'), 'tenantId') }
  }
  if (kind === 'room') return { kind: 'room', roomId: testRoom(targetKey(target, 'roomId')) }
  if (kind === 'all') {
    if (targetKey(target, 'isConfirmed') !== true) {
      throw invalidRequest('isConfirmed', 'must be true')
    }
    return { kind }
  }
  throw invalidRequest('target', "must have the kind 'user', 'tenant', 'room' or 'all'")
}

/**
 * The target as the audit records it.
 *
 * @param aim - Where the call is aimed.
 */
export function auditTarget(aim: EmitAim): AdminAuditTarget {
  switch (aim.kind) {
    case 'user':
    case 'tenant-user':
      return { kind: 'user', id: aim.userId }
    case 'tenant':
      return { kind: 'tenant', id: aim.tenantId }
    case 'room':
      return { kind: 'room', id: aim.roomId }
    case 'all':
      return { kind: 'all', id: null }
  }
}

/** The payload as JSON text, or `undefined` when it has none. */
function jsonOf(value: unknown): string | undefined {
  try {
    return JSON.stringify(value === undefined ? null : value) as string | undefined
  } catch {
    // A cycle, a bigint or a `toJSON` that threw: its text may hold the payload, so it goes nowhere.
    return undefined
  }
}

/**
 * The payload, serialized once. What is sent is parsed back from that text, so the size measured is
 * the size sent and a `toJSON` or a later change by the caller cannot alter it.
 *
 * @param value - What was given.
 * @returns The copy to send and its size in bytes.
 */
export function serializePayload(value: unknown): {
  readonly json: string
  readonly bytes: number
} {
  const json = jsonOf(value)
  if (json === undefined) throw invalidRequest('payload', 'must be a value JSON can hold')
  return { json, bytes: Buffer.byteLength(json) }
}

/**
 * The copy of the payload to send.
 *
 * @param serialized - What `serializePayload` answered.
 * @param maxBytes - The most bytes accepted.
 * @throws HttpException `REALTIME_ADMIN_LIMIT_EXCEEDED` above `maxBytes`.
 */
export function payloadWithin(
  serialized: { readonly json: string; readonly bytes: number },
  maxBytes: number
): TestPayload {
  if (serialized.bytes > maxBytes) throw limitExceeded('payload', maxBytes)
  return { data: JSON.parse(serialized.json) as unknown, bytes: serialized.bytes }
}
