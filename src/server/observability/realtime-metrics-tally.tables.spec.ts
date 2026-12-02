/**
 * @fileoverview Pins the three `as const` tables of the metrics tally by exact value.
 * @layer observability
 */
import { EVICTION_REASONS, REFUSAL_REASONS, TALLY_TRANSPORTS } from './realtime-metrics-tally'

// Stryker does not mutate an array literal under `as const`, so no mutant guards these tables.
describe('the metrics tally value tables', () => {
  // Scenario: a refusal reason added, dropped or renamed. Expected: this comparison fails.
  // Why: each is a label a host's dashboard groups by.
  it('REFUSAL_REASONS holds exactly the handshake refusal reasons', () => {
    expect(REFUSAL_REASONS).toStrictEqual(['limit', 'unauthorized', 'unavailable', 'error'])
  })

  // Scenario: an eviction reason added, dropped or renamed. Expected: this comparison fails.
  // Why: same as above, for closed connections.
  it('EVICTION_REASONS holds exactly the eviction reasons', () => {
    expect(EVICTION_REASONS).toStrictEqual(['per_user_cap', 'slow_consumer', 'revoked'])
  })

  // Scenario: a transport added, dropped or renamed. Expected: this comparison fails.
  // Why: a count is kept only for a listed transport.
  it('TALLY_TRANSPORTS holds exactly the counted transports', () => {
    expect(TALLY_TRANSPORTS).toStrictEqual(['sse', 'websocket'])
  })
})
