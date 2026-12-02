/**
 * @fileoverview Installs and restores the `EventSource` global for specs that stand in for the browser's.
 * @layer test
 */

/** Sets `globalThis.EventSource`; the stand-in is whatever the spec built, so it is not typed. */
export function setEventSource(value: unknown): void {
  Reflect.set(globalThis, 'EventSource', value)
}
