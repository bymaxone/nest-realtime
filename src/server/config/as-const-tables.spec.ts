/**
 * @fileoverview Pins the `as const` tables of the option validation by exact value.
 * @layer config
 */
import { GROUP_NAMES, HOOK_NAMES, REQUIRED_FUNCTIONS } from './validate-shapes'
import { REAUTH_INTEGER_OPTIONS } from './validate-options'

// Stryker does not mutate a literal under `as const`, so no mutant guards these tables.
describe('the option validation value tables', () => {
  // Scenario: a function added to or dropped from what a pluggable piece must have. Expected: this fails.
  // Why: the list decides which missing function the boot refuses; a dropped name lets that piece through.
  it('REQUIRED_FUNCTIONS holds exactly the functions each piece must have', () => {
    expect(REQUIRED_FUNCTIONS).toStrictEqual({
      pubsub: ['publish', 'subscribe'],
      offlineQueue: ['append', 'retrieveSince', 'acknowledge'],
      presence: ['setOnline', 'setOffline', 'isOnline', 'listOnlineByTenant', 'countOnline']
    })
  })

  // Scenario: a hook added, dropped or renamed. Expected: this comparison fails.
  // Why: only a listed hook is checked to be a function.
  it('HOOK_NAMES holds exactly the lifecycle hooks', () => {
    expect(HOOK_NAMES).toStrictEqual([
      'onConnect',
      'onDisconnect',
      'onError',
      'onReauthenticationFailed',
      'onDeliveryFailure'
    ])
  })

  // Scenario: a group added, dropped or renamed. Expected: this comparison fails.
  // Why: only a listed group is checked to be an object.
  it('GROUP_NAMES holds exactly the option groups', () => {
    expect(GROUP_NAMES).toStrictEqual(['sse', 'websocket', 'reauthenticationPolicy'])
  })

  // Scenario: an option, a bound or a timer cap changed. Expected: this comparison fails.
  // Why: each row is a bound the boot enforces; the interval cap is the timer bound in whole seconds.
  it('REAUTH_INTEGER_OPTIONS holds exactly the integer options and their bounds', () => {
    expect(REAUTH_INTEGER_OPTIONS).toStrictEqual([
      ['intervalSeconds', 1, 2_147_483],
      ['cacheTtlMs', 0, undefined],
      ['revalidateTimeoutMs', 1, 2_147_483_647],
      ['concurrency', 1, undefined]
    ])
  })
})
