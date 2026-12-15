/**
 * @fileoverview Keyset cursors: where a page ended, bound to the listing that issued it.
 * @layer utils
 *
 * A cursor is not signed, because it grants nothing: what a listing returns is bounded by the
 * parameters of the call, and a cursor only says where in that to continue. It carries a digest of
 * the method and filters, so that one issued for another listing is refused.
 */
import { createHash } from 'node:crypto'
import { ADMISSION_ROOM_LIMITS, isArray } from '@bymax-one/nest-realtime/internal'
import { invalidRequest } from './admin-errors'
import { MAX_CURSOR_LENGTH } from './admin.constants'

/** The values that order one item after another, in the order they are compared. */
export type SortKey = readonly (string | number)[]

/** The parts of the key a room listing sorts by, as {@link roomKey} builds it. */
export const ROOM_KEY_SHAPE = ['string', 'string'] as const

/**
 * The sort key of a room. A name has no length limit and a cursor has one, so the key holds the
 * name up to the length a room is normally allowed and, for a longer name, a digest of the whole of
 * it. Names up to that length are therefore listed in name order.
 *
 * @param name - The room.
 */
export function roomKey(name: string): SortKey {
  const limit = ADMISSION_ROOM_LIMITS.MAX_ROOM_NAME_LENGTH
  if (name.length <= limit) return [name, '']
  // The code units are hashed as they are, so that names differing only in an unpaired one differ.
  const digest = createHash('sha256').update(name, 'utf16le').digest('base64url')
  return [name.slice(0, limit), digest]
}

/** The digest of the listing a cursor belongs to. */
function scopeOf(scope: readonly (string | null)[]): string {
  return createHash('sha256').update(JSON.stringify(scope)).digest('base64url')
}

/**
 * The cursor for the page that follows the item with `key`.
 *
 * @param scope - The method and its filters.
 * @param key - The sort key of the last item of the page.
 */
export function encodeCursor(scope: readonly (string | null)[], key: SortKey): string {
  return Buffer.from(JSON.stringify([scopeOf(scope), ...key])).toString('base64url')
}

/** Whether a decoded key has the types the listing sorts by. */
function hasShape(
  key: readonly unknown[],
  shape: readonly ('string' | 'number')[]
): key is SortKey {
  return (
    key.length === shape.length &&
    key.every((part, index) =>
      shape[index] === 'number' ? Number.isFinite(part) : typeof part === 'string'
    )
  )
}

/**
 * The sort key a cursor holds, or `undefined` when no cursor was given.
 *
 * @param cursor - What was given.
 * @param scope - The method and filters of this call.
 * @param shape - The type of each part of the key.
 * @throws HttpException `REALTIME_ADMIN_INVALID_REQUEST` for a cursor this listing did not issue.
 */
export function decodeCursor(
  cursor: unknown,
  scope: readonly (string | null)[],
  shape: readonly ('string' | 'number')[]
): SortKey | undefined {
  if (cursor === undefined) return undefined
  const refusal = invalidRequest('cursor', 'must be a cursor this listing issued')
  if (typeof cursor !== 'string' || cursor.length > MAX_CURSOR_LENGTH) throw refusal
  let decoded: unknown
  try {
    decoded = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'))
  } catch {
    // What does not decode is not an array, so the check below refuses it.
  }
  if (!isArray(decoded)) throw refusal
  const [issuedFor, ...key] = decoded
  if (issuedFor !== scopeOf(scope) || !hasShape(key, shape)) throw refusal
  return key
}

/** Orders two sort keys of the same shape; strings by code unit, so the order never depends on a locale. */
export function compareKeys(left: SortKey, right: SortKey): number {
  for (const [index, part] of left.entries()) {
    const other = right[index] as string | number
    if (part < other) return -1
    if (part > other) return 1
  }
  return 0
}

/**
 * One page of `items`: those after the cursor's key, in key order.
 *
 * Keyset rather than offset, so that an item that goes away between two pages neither repeats
 * another nor makes one be skipped.
 *
 * @param items - Everything the listing covers.
 * @param keyOf - The sort key of an item, unique among them.
 * @param after - The key the previous page ended at.
 * @param limit - Items in the page.
 * @param scope - The method and filters, for the next cursor.
 */
export function pageAfter<T>(
  items: readonly T[],
  keyOf: (item: T) => SortKey,
  after: SortKey | undefined,
  limit: number,
  scope: readonly (string | null)[]
): { readonly items: readonly T[]; readonly nextCursor: string | null } {
  const rest = items
    .map((item) => ({ item, key: keyOf(item) }))
    .filter(({ key }) => after === undefined || compareKeys(key, after) > 0)
    .sort((left, right) => compareKeys(left.key, right.key))
  const page = rest.slice(0, limit)
  const last = page.at(-1)
  return {
    items: page.map(({ item }) => item),
    nextCursor: rest.length > limit && last !== undefined ? encodeCursor(scope, last.key) : null
  }
}
