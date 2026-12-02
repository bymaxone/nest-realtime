/**
 * @fileoverview Hands a partial stand-in for an ioredis client to code that is typed to take one, for specs.
 * @layer test
 */
import type { Redis } from 'ioredis'

/**
 * Hands a partial stand-in to code that is typed to take an ioredis client.
 *
 * A spec names only the members the code under test calls; the client has several hundred more,
 * and a literal that listed them all would bury what the case is about. The one place that
 * accepts the gap is this assertion, so a spec reads as a fake and not as a cast. `members` is
 * an `object` on purpose: a literal is not checked against the client's method signatures, which
 * is the whole point of a partial fake, but a string or a number is refused.
 */
export function redisFake(members: object = {}): Redis {
  return members as Redis
}
