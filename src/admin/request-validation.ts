/**
 * @fileoverview Reading and checking the parameters of an admin call.
 * @layer utils
 *
 * The parameters are what a controller passed on from a request, so each is read as `unknown` and
 * checked, and a key found only on a root prototype is not read at all.
 */
import {
  ADMISSION_ROOM_LIMITS,
  isArray,
  isWellFormed,
  readHostKey
} from '@bymax-one/nest-realtime/internal'
import { invalidRequest, limitExceeded } from './admin-errors'
import {
  DEFAULT_PAGE_LIMIT,
  MAX_ID_LENGTH,
  MAX_PAGE_LIMIT,
  MAX_PREFIX_LENGTH
} from './admin.constants'
import type { AdminTransport } from './admin.interface'

/** A control character of either block. */
const CONTROL_CHARACTER = /\p{Cc}/u

/** Prefixes of the rooms the library composes, which a prefix filter may not name. */
const RESERVED_PREFIXES: readonly string[] = ['user:', 'tenant:', 'connection:']

/**
 * The parameters object of a call, as something its keys can be read from.
 *
 * @param params - What the method was given.
 * @returns A reader of one key.
 * @throws HttpException `REALTIME_ADMIN_INVALID_REQUEST` when it is not an object.
 */
export function parameters(params: unknown): (key: string) => unknown {
  if (typeof params !== 'object' || params === null || isArray(params)) {
    throw invalidRequest('params', 'must be an object')
  }
  return (key) => readHostKey(params, key)
}

/** `value`, when it is well-formed UTF-16: the name of a tenant, a user or a room is read the same way by every layer. */
function wellFormed(value: string, field: string): string {
  if (!isWellFormed(value))
    throw invalidRequest(field, 'must be well-formed UTF-16: it holds an unpaired surrogate')
  return value
}

/**
 * A required identifier: a non-blank string of at most 256 characters with no control character.
 *
 * @param value - What was given.
 * @param field - The parameter, for the error.
 */
export function identifier(value: unknown, field: string): string {
  if (
    typeof value !== 'string' ||
    value.trim() === '' ||
    value.length > MAX_ID_LENGTH ||
    CONTROL_CHARACTER.test(value)
  ) {
    throw invalidRequest(
      field,
      `must be a non-blank string of at most ${MAX_ID_LENGTH} characters with no control character`
    )
  }
  return wellFormed(value, field)
}

/** `identifier`, for a parameter that may be left out. */
export function optionalIdentifier(value: unknown, field: string): string | undefined {
  return value === undefined ? undefined : identifier(value, field)
}

/**
 * The page size: 50 when left out, at most 200.
 *
 * @param value - What was given.
 * @throws HttpException `REALTIME_ADMIN_LIMIT_EXCEEDED` above the ceiling, `REALTIME_ADMIN_INVALID_REQUEST`
 *   for anything that is not a positive integer.
 */
export function pageLimit(value: unknown): number {
  if (value === undefined) return DEFAULT_PAGE_LIMIT
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw invalidRequest('limit', `must be an integer from 1 to ${MAX_PAGE_LIMIT}`)
  }
  if (value > MAX_PAGE_LIMIT) throw limitExceeded('limit', MAX_PAGE_LIMIT)
  return value
}

/** The transport filter, when given. */
export function transportFilter(value: unknown): AdminTransport | undefined {
  if (value === undefined || value === 'sse' || value === 'websocket') return value
  throw invalidRequest('transport', "must be 'sse' or 'websocket'")
}

/**
 * The room prefix filter, when given: 1 to 64 characters, naming no prefix the library composes.
 *
 * @param value - What was given.
 */
export function prefixFilter(value: unknown): string | undefined {
  if (value === undefined) return undefined
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > MAX_PREFIX_LENGTH ||
    RESERVED_PREFIXES.some((reserved) => value.startsWith(reserved))
  ) {
    throw invalidRequest(
      'prefix',
      `must be 1 to ${MAX_PREFIX_LENGTH} characters and not start with a reserved prefix`
    )
  }
  return value
}

/**
 * The name of one room. A `connection:` room is the transport's own and is not one to ask about.
 *
 * @param value - What was given.
 */
export function roomName(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > ADMISSION_ROOM_LIMITS.MAX_ROOM_NAME_LENGTH ||
    value.startsWith('connection:')
  ) {
    throw invalidRequest(
      'roomId',
      `must be a room name of 1 to ${ADMISSION_ROOM_LIMITS.MAX_ROOM_NAME_LENGTH} characters`
    )
  }
  return wellFormed(value, 'roomId')
}
