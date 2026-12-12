/**
 * @fileoverview Puts the process in the state the library refuses to work in, for specs that follow a refusal.
 * @layer test
 */
import { unplant } from './builtin-plant'

/**
 * Fills a slot the library expects to be empty, one that nothing in a spec asks for, so every check of the built-ins
 * fails until the returned function empties it again.
 */
export function replaceABuiltin(): () => void {
  Object.defineProperty(String.prototype, Symbol.search, { configurable: true, value: () => -1 })
  return () => unplant(String.prototype, Symbol.search)
}

/** Runs `run` with a built-in replaced from before the call, and answers what it threw or rejected with. */
export async function underReplacement(run: () => unknown): Promise<unknown> {
  const restore = replaceABuiltin()
  try {
    await run()
    return undefined
  } catch (error) {
    return error
  } finally {
    restore()
  }
}
