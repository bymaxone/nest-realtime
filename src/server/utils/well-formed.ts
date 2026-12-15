/**
 * @fileoverview The test for a string that is well-formed UTF-16, shared by every boundary that names a tenant, a user or a room.
 * @layer utils
 */

/**
 * A code unit in the surrogate range that does not belong to a pair. In unicode mode the engine reads a valid pair as one
 * code point, so only an unpaired unit is left to match; U+FFFD, which is a character of its own, is not.
 */
const LONE_SURROGATE = /\p{Surrogate}/u

/**
 * True when `value` holds no unpaired surrogate.
 *
 * An identifier must be well-formed UTF-16 so that every layer reads it the same way. The identifiers that compose a
 * room name are refused at the boundary rather than carried further.
 *
 * @param value - The string to test.
 */
export function isWellFormed(value: string): boolean {
  return !LONE_SURROGATE.test(value)
}
