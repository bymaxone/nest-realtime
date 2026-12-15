/**
 * @fileoverview Unit tests for the well-formed UTF-16 test.
 * @layer utils
 */
import { isWellFormed } from './well-formed'

describe('isWellFormed', () => {
  // A name made of ordinary characters, a valid pair or the replacement character is well-formed:
  // U+FFFD is a character of its own, not an unpaired unit.
  it.each(['', 'tenant-1', 'café', 't-\u{10000}', 't-�', '😀'])('accepts %j', (value) => {
    expect(isWellFormed(value)).toBe(true)
  })

  // A high or a low surrogate with no partner is refused wherever it sits, including the ends and
  // two in a row in the wrong order.
  it.each(['\uD800', '\uDC00', 't-\uD800', '\uDC00-t', 'a\uD800b', '\uDC00\uD800', '\uD800\uD800'])(
    'refuses %j',
    (value) => {
      expect(isWellFormed(value)).toBe(false)
    }
  )
})
