/**
 * @fileoverview Pins the `as const` table of the Redis bus by exact value.
 * @layer pubsub
 */
import { CONNECTION_OVER } from './redis-realtime-pubsub'

// Stryker does not mutate an array literal under `as const`, so no mutant guards this table.
describe('the Redis bus value table', () => {
  // Scenario: a status event added, dropped or renamed. Expected: this comparison fails.
  // Why: only a listed event ends a first connection attempt.
  it('CONNECTION_OVER holds exactly the events that end a first connection attempt', () => {
    expect(CONNECTION_OVER).toStrictEqual(['ready', 'close', 'reconnecting', 'end'])
  })
})
