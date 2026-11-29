/**
 * @fileoverview Marks a promise handled where a test creates it, for a test that awaits it only after other
 * statements have run.
 * @layer test
 */

/** `Promise.prototype.then` as it was when this module loaded, before any test replaced it. */
const nativeThen = Promise.prototype.then

/**
 * Returns `promise` unchanged, with a rejection handler already attached. The test still awaits it, and a
 * rejection still fails the test there. Without the handler, an `expect` that fails before that await
 * would leave the promise to reject unhandled after the test ended, in whichever spec runs next, or
 * crash the worker, and the failure would not be reported against this test. The handler is attached
 * through the native `then`, so a `then` that a test plants afterwards cannot intercept it.
 *
 * @param promise - The promise the test awaits later.
 * @returns The same promise.
 */
export function handledAtCreation<T>(promise: Promise<T>): Promise<T> {
  Reflect.apply(nativeThen, promise, [undefined, () => undefined])
  return promise
}
