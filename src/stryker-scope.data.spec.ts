/**
 * @fileoverview Pins the entries `stryker-scope.data` requires of the shipped closure. The scope spec accepts any
 * closure that contains them, so a shorter list would pass it.
 *
 * @layer tests
 */
import { EXPECTED } from './stryker-scope.data'

describe('the expected shipped entries', () => {
  // Scenario: the list the scope spec looks for in the closure. Expected: the barrel of each of the seven entry points.
  it('names the seven entry barrels', () => {
    expect(EXPECTED.includes).toStrictEqual([
      'src/internal/index.ts',
      'src/server/index.ts',
      'src/websocket/index.ts',
      'src/observability/index.ts',
      'src/shared/index.ts',
      'src/react/index.ts',
      'src/admin/index.ts'
    ])
  })

  // Scenario: the whole table, including the two numbers. Expected: seven entries and 128 shipped files.
  // Why: `as const` hides the literal from Stryker, and the scope spec compares against these numbers, so a changed
  // one would move what it accepts without a mutant noticing.
  it('holds exactly the entry count, the barrels and the shipped file count', () => {
    expect(EXPECTED).toStrictEqual({
      entries: 7,
      includes: [
        'src/internal/index.ts',
        'src/server/index.ts',
        'src/websocket/index.ts',
        'src/observability/index.ts',
        'src/shared/index.ts',
        'src/react/index.ts',
        'src/admin/index.ts'
      ],
      shipped: 128
    })
  })
})
