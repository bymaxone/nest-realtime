/**
 * @fileoverview The WebSocket code calls the built-ins the shared runtime took when it recorded its baseline.
 * @layer infrastructure
 *
 * The shared runtime records the baseline of the built-ins when it loads, and the WebSocket entry loads after it. A static
 * replaced between the two loads and put back before the check is the original again when the check runs, so the copy the
 * WebSocket code calls has to be the one taken with the baseline, not one taken when the WebSocket entry loads.
 */
import type * as OriginPolicy from './origin-policy'

const define = Object.defineProperty
const describe_ = Object.getOwnPropertyDescriptor

/** The slots a case may replace, with what each held when this file loaded. */
const ORIGINALS: readonly (readonly [object, string, unknown])[] = [
  [Array.prototype, 'includes', Array.prototype.includes],
  [Object, 'freeze', Object.freeze]
]

/**
 * Load the shared runtime, run `swap` and load the origin policy, then put back what `swap` replaced. The modules are
 * fresh, so the runtime records its baseline here and not in an earlier file.
 */
function loadWithSwapBetween(holder: object, key: string, value: unknown): typeof OriginPolicy {
  let policy: typeof OriginPolicy | undefined
  jest.isolateModules(() => {
    require('@bymax-one/nest-realtime/internal')
    const descriptor = describe_(holder, key) as PropertyDescriptor
    define(holder, key, { value, configurable: true, writable: true })
    try {
      policy = require('./origin-policy') as typeof OriginPolicy
    } finally {
      define(holder, key, descriptor)
    }
  })
  return policy as typeof OriginPolicy
}

afterEach(() => {
  // A case that left a static replaced fails here, by name, and not in a later file.
  for (const [holder, key, original] of ORIGINALS) {
    expect((holder as Record<string, unknown>)[key]).toBe(original)
  }
})

describe('the WebSocket code, with a static replaced and put back between the two loads', () => {
  // Scenario: `Array.prototype.includes` answers true for anything while the origin policy loads, and is the original again
  // afterwards. Expected: an origin the list does not hold is still refused.
  it('refuses an unlisted origin', () => {
    const { allowRequestFor } = loadWithSwapBetween(Array.prototype, 'includes', () => true)
    const answer = jest.fn()

    allowRequestFor(['https://app.example'], undefined)(
      { headers: { upgrade: 'websocket', origin: 'https://other.example' } } as never,
      answer
    )

    expect(answer).toHaveBeenCalledTimes(1)
    expect(answer).toHaveBeenCalledWith('forbidden', false)
  })

  // Scenario: `Object.freeze` gives back its argument untouched while the origin policy loads. Expected: the list of
  // transports the policy leaves is still frozen.
  it('freezes the transports the policy leaves', () => {
    const { POLICY_TRANSPORTS } = loadWithSwapBetween(Object, 'freeze', (value: unknown) => value)

    expect(POLICY_TRANSPORTS).toEqual(['websocket'])
    expect(Object.isFrozen(POLICY_TRANSPORTS)).toBe(true)
  })
})
