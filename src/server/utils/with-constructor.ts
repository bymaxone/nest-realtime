/**
 * @fileoverview The `constructor` of a record the library registers as a provider value.
 * @layer utils
 */
import { defineProperty, NativeObject } from './captured-builtins'

/**
 * Give `record` an own, non-enumerable `constructor`, `Object`, without giving it a prototype.
 *
 * Libraries that walk the providers of an application (GraphQL, Apollo, CQRS) read `instance.constructor`
 * without checking, so a provider value without one stops the application at boot.
 *
 * @param record - A record with no prototype, still open to new properties.
 * @returns The same record.
 */
export function withConstructor<T extends object>(record: T): T {
  // Every attribute is written: a `constructor` key the host's options carried is replaced as a whole. The descriptor has
  // no prototype, since `defineProperty` reads its fields with inheritance.
  const descriptor: unknown = {
    __proto__: null,
    value: NativeObject,
    writable: false,
    enumerable: false,
    configurable: false
  }
  defineProperty(record, 'constructor', descriptor as PropertyDescriptor)
  return record
}
