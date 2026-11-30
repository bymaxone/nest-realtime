/**
 * @fileoverview A built-in replaced by host code that runs between the check of the built-ins and their use.
 * @layer utils
 *
 * The entry points compare the built-ins with what they were at load, then read the host's values. A getter on one of those
 * values runs inside that window and can replace a static the code then calls. The code calls what it took at load, so the
 * replacement changes no decision.
 */
import { validateOptions } from '../config/validate-options'
import type { BymaxRealtimeModuleOptions } from '../interfaces/realtime-module-options.interface'
import type { AuthenticationResult } from '../interfaces/connection-authenticator.interface'
import { admitRooms } from './admit-rooms'

const define = Object.defineProperty
const describe_ = Object.getOwnPropertyDescriptor

/** The statics a case may replace, with what each held when this file loaded. */
const ORIGINALS: readonly (readonly [object, string, unknown])[] = [
  [Object, 'freeze', Object.freeze],
  [Object, 'entries', Object.entries],
  [Number, 'isSafeInteger', Number.isSafeInteger]
]

/** The slots a case replaced, with their descriptors, put back in reverse order by `restore`. */
const replaced: [object, string, PropertyDescriptor][] = []

/** Replace `holder[key]` by `value`, keeping the descriptor for `restore`. */
function replace(holder: object, key: string, value: unknown): void {
  replaced.push([holder, key, describe_(holder, key) as PropertyDescriptor])
  define(holder, key, { value, configurable: true, writable: true })
}

/** Put back every slot `replace` changed, last first. */
function restore(): void {
  for (let n = replaced.length - 1; n >= 0; n -= 1) {
    const [holder, key, descriptor] = replaced[n] as [object, string, PropertyDescriptor]
    define(holder, key, descriptor)
  }
  replaced.length = 0
}

/** Run `call` and return what it threw, or `undefined` when it returned. */
function thrown(call: () => unknown): unknown {
  try {
    call()
    return undefined
  } catch (error) {
    return error
  }
}

afterEach(() => {
  // A case that left a static replaced fails here, by name, and not in a later file.
  restore()
  for (const [holder, key, original] of ORIGINALS) {
    expect((holder as Record<string, unknown>)[key]).toBe(original)
  }
})

describe('admitRooms, with a getter on the result that replaces a static', () => {
  // Scenario: a result with rooms and no roles has an enumerable getter, which the copy of the result runs after the last check
  // of the rooms, and it makes `Object.freeze` give back its argument untouched. Expected: the rooms admitted are still frozen.
  it('freezes the rooms it admits while Object.freeze freezes nothing', () => {
    const result = { userId: 'u1', rooms: ['r1'] } as Record<string, unknown>
    define(result, 'label', {
      enumerable: true,
      get: () => {
        replace(Object, 'freeze', (value: unknown) => value)
        return 'l1'
      }
    })

    const admitted = admitRooms(result as unknown as AuthenticationResult)
    restore()

    expect(admitted.rooms).toEqual(['r1'])
    expect(Object.isFrozen(admitted.rooms)).toBe(true)
  })
})

describe('validateOptions, with a getter on the options that replaces a static', () => {
  /** Options whose `transport` getter runs `swap` after the check and before the rest is validated. */
  function swapping(swap: () => void, rest: Record<string, unknown>): BymaxRealtimeModuleOptions {
    const options = { authenticator: { authenticate: () => undefined }, ...rest }
    define(options, 'transport', {
      enumerable: true,
      get: () => {
        swap()
        return 'sse'
      }
    })
    return options as unknown as BymaxRealtimeModuleOptions
  }

  // Scenario: the getter makes `Number.isSafeInteger` answer true for anything, and `sse.replayBufferSize` is 1.5. Expected:
  // refused as not an integer.
  it('refuses a fractional integer option while Number.isSafeInteger answers yes to everything', () => {
    const options = swapping(() => replace(Number, 'isSafeInteger', () => true), {
      sse: { replayBufferSize: 1.5 }
    })

    const error = thrown(() => validateOptions(options))
    restore()

    expect((error as Error | undefined)?.message).toContain(
      'options.sse.replayBufferSize must be an integer'
    )
  })

  // Scenario: the getter makes `Object.entries` list nothing, and `pubsub` has no `publish`. Expected: refused for the missing
  // function, since the pieces are still all checked.
  it('checks every piece while Object.entries lists nothing', () => {
    const options = swapping(() => replace(Object, 'entries', () => []), {
      pubsub: { subscribe: () => undefined }
    })

    const error = thrown(() => validateOptions(options))
    restore()

    expect((error as Error | undefined)?.message).toContain('pubsub.publish')
  })
})
