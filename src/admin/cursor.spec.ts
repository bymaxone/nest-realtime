/**
 * @fileoverview Unit tests for keyset cursors.
 * @layer utils
 */
import { MAX_CURSOR_LENGTH } from './admin.constants'
import {
  ROOM_KEY_SHAPE,
  compareKeys,
  decodeCursor,
  encodeCursor,
  pageAfter,
  roomKey
} from './cursor'

const SCOPE = ['listConnections', 't1', null]
const SHAPE = ['number', 'string'] as const

/** Text as the cursor encoding carries it. */
const encoded = (value: string) => Buffer.from(value).toString('base64url')

const refused = expect.objectContaining({
  code: 'REALTIME_ADMIN_INVALID_REQUEST',
  response: expect.objectContaining({ details: { field: 'cursor' } })
})

describe('cursor', () => {
  // What one page issues, the next call reads back.
  it('round-trips a key for the listing that issued it', () => {
    expect(decodeCursor(encodeCursor(SCOPE, [5, 'c1']), SCOPE, SHAPE)).toEqual([5, 'c1'])
    expect(decodeCursor(undefined, SCOPE, SHAPE)).toBeUndefined()
  })

  // A cursor of another method, tenant or filter does not continue this listing.
  it.each([
    [['listRooms', 't1', null]],
    [['listConnections', 't2', null]],
    [['listConnections', 't1', 'sse']]
  ])('refuses a cursor issued for %p', (other) => {
    expect(() => decodeCursor(encodeCursor(other, [5, 'c1']), SCOPE, SHAPE)).toThrow(refused)
  })

  // Anything this listing did not write is refused the same way.
  it.each([
    7,
    '',
    'not base64 json',
    encoded('{"a":1}'),
    encoded('[]'),
    encodeCursor(SCOPE, [5]),
    encodeCursor(SCOPE, [5, 'c1', 'x']),
    encodeCursor(SCOPE, ['5', 'c1']),
    encodeCursor(SCOPE, [5, 1]),
    'A'.repeat(4_097)
  ])('refuses %p', (cursor) => {
    expect(() => decodeCursor(cursor, SCOPE, SHAPE)).toThrow(refused)
  })

  // The size is checked before anything is decoded or parsed.
  it('does not parse a cursor over the ceiling', () => {
    const parse = jest.spyOn(JSON, 'parse')
    expect(() => decodeCursor('A'.repeat(4_097), SCOPE, SHAPE)).toThrow(refused)
    expect(parse).not.toHaveBeenCalled()
    expect(() => decodeCursor('A'.repeat(4_096), SCOPE, SHAPE)).toThrow(refused)
    expect(parse).toHaveBeenCalledTimes(1)
  })

  // Keys order by their first differing part, strings by code unit.
  it('orders keys part by part', () => {
    expect(compareKeys([1, 'b'], [2, 'a'])).toBeLessThan(0)
    expect(compareKeys([2, 'a'], [1, 'b'])).toBeGreaterThan(0)
    expect(compareKeys([1, 'B'], [1, 'a'])).toBeLessThan(0)
    expect(compareKeys([1, 'a'], [1, 'a'])).toBe(0)
  })

  // Whatever the name is made of, its key fits in a cursor the listing accepts back.
  it.each(['a', 'é', '\u0001', '"', '😀', '\ud800'])('issues an accepted cursor for %j', (unit) => {
    const key = roomKey(unit.repeat(20_000))
    const cursor = encodeCursor(SCOPE, key)
    expect(cursor.length).toBeLessThanOrEqual(MAX_CURSOR_LENGTH)
    expect(decodeCursor(cursor, SCOPE, ROOM_KEY_SHAPE)).toEqual(key)
  })

  // Distinct names have distinct keys, past the length the key holds of them and after the name
  // that is exactly that long.
  it('keys long room names apart', () => {
    const held = 'r'.repeat(256)
    const names = [held, `${held}a`, `${held}b`, `${held}\ud800`, `${held}\ud801`]
    const keys = names.map(roomKey)
    expect(new Set(keys.map((key) => JSON.stringify(key))).size).toBe(names.length)
    expect(keys.every((key) => compareKeys(roomKey(held), key) <= 0)).toBe(true)
    expect(roomKey('r-a')).toEqual(['r-a', ''])
  })

  // Pages partition the items: no repeat, no gap, and the last one has no cursor.
  it('walks every item once in key order', () => {
    const items = ['d', 'a', 'c', 'b']
    const keyOf = (item: string) => [item]
    const first = pageAfter(items, keyOf, undefined, 2, ['l'])
    expect(first.items).toEqual(['a', 'b'])
    const after = decodeCursor(first.nextCursor, ['l'], ['string'])
    const second = pageAfter(items, keyOf, after, 2, ['l'])
    expect(second).toEqual({ items: ['c', 'd'], nextCursor: null })
  })

  // The item the cursor points at may be gone; the next page still starts after its place.
  it('continues after a key whose item left', () => {
    const page = pageAfter(['a', 'c'], (item) => [item], ['b'], 5, ['l'])
    expect(page).toEqual({ items: ['c'], nextCursor: null })
  })
  // The refusal says which parameter and why, the same for every way of failing.
  it.each(['not a cursor', 7])('says why it refused %p', (cursor) => {
    expect(() => decodeCursor(cursor, SCOPE, SHAPE)).toThrow(
      '`cursor` must be a cursor this listing issued'
    )
  })
})
