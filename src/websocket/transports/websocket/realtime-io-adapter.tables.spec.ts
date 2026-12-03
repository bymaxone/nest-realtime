/**
 * @fileoverview Pins the two `as const` tables of the Socket.IO adapter by exact value.
 * @layer websocket
 */
import { ADAPTER_COMMANDS, SUBSCRIBER_OVERRIDES } from './realtime-io-adapter'

// Stryker does not mutate a literal under `as const`, so no mutant guards these tables.
describe('the Socket.IO adapter value tables', () => {
  // Scenario: a command added, dropped or renamed. Expected: this comparison fails.
  // Why: only a listed command is wrapped on the subscriber the Redis adapter is given.
  it('ADAPTER_COMMANDS holds exactly the commands the adapter sends', () => {
    expect(ADAPTER_COMMANDS).toStrictEqual([
      'subscribe',
      'psubscribe',
      'unsubscribe',
      'punsubscribe'
    ])
  })

  // Scenario: an override added, dropped or revalued. Expected: this comparison fails.
  // Why: each is what keeps the one SUBSCRIBE the adapter sends from being lost.
  it('SUBSCRIBER_OVERRIDES holds exactly the five subscriber options', () => {
    expect(SUBSCRIBER_OVERRIDES).toStrictEqual({
      autoResendUnfulfilledCommands: true,
      autoResubscribe: true,
      disconnectTimeout: 1,
      enableOfflineQueue: true,
      maxRetriesPerRequest: null
    })
  })
})
