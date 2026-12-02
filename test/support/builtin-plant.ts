/**
 * Plants and removes members of a built-in (`Object.prototype`, `Promise`, `Array.prototype`, `util.types`) for a spec
 * that forges what a hostile realm or an APM could do to it. `Reflect.set` and `Reflect.deleteProperty` answer `false`
 * where an assignment or `delete` in strict mode throws, so both helpers throw on `false` and a plant that did not
 * land cannot leave a spec passing for the wrong reason.
 */
export function plant(target: object, key: PropertyKey, value: unknown): void {
  if (!Reflect.set(target, key, value)) {
    throw new TypeError(`could not set ${String(key)}`)
  }
}

/** The counterpart of `plant` for a key that has to go: throws when the key is not configurable. */
export function unplant(target: object, key: PropertyKey): void {
  if (!Reflect.deleteProperty(target, key)) {
    throw new TypeError(`could not delete ${String(key)}`)
  }
}
